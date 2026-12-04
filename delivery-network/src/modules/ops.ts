import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs, compensationRules, deliveryAssignmentTasks, deliveryAssignments, deliveryEvents, deliveryIncidents, deliveryTasks, deliveryZones, riderAvailability, riderCurrentLocation,
  riders, serviceAreas, supportMessages, supportTickets,
} from "@/db/schema";
import { SUPPORT_CATEGORIES } from "@/lib/constants";
import { E } from "@/lib/http";
import { decrypt, maskPhone } from "@/lib/crypto";
import { sha256 } from "@/lib/crypto";
import { validateRuleParams, computeCompensation, type CompRule } from "@/lib/compensation-core";
import { audit, notify } from "./core";
import { getDispatchConfig } from "./config";
import { loadRules } from "./finance";
import { pushConfigured } from "./push";

/* ───────────────────────── Rider support ───────────────────────── */
export async function createTicket(riderId: string, i: { category: string; subject: string; body: string; taskId?: string }, idempotencyKey?: string) {
  if (!(SUPPORT_CATEGORIES as readonly string[]).includes(i.category)) throw E.badRequest("Unknown category");
  const priority = i.category === "EMERGENCY" ? "URGENT" : i.category === "SAFETY_ISSUE" ? "HIGH" : "NORMAL";
  const requestHash = idempotencyKey ? sha256(JSON.stringify({ category: i.category, subject: i.subject, body: i.body, taskId: i.taskId ?? null })) : null;
  return db.transaction(async (tx) => {
    if (idempotencyKey) {
      const [existing] = await tx.select().from(supportTickets).where(and(eq(supportTickets.riderId, riderId), eq(supportTickets.idempotencyKey, idempotencyKey))).limit(1);
      if (existing) {
        if (existing.requestHash !== requestHash) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with different ticket details");
        return { ...existing, replayed: true };
      }
    }
    const [t] = await tx.insert(supportTickets).values({
      riderId, category: i.category, subject: i.subject.slice(0, 140), taskId: i.taskId ?? null, priority, idempotencyKey: idempotencyKey ?? null, requestHash,
    }).onConflictDoNothing().returning();
    if (!t) {
      const [existing] = idempotencyKey ? await tx.select().from(supportTickets).where(and(eq(supportTickets.riderId, riderId), eq(supportTickets.idempotencyKey, idempotencyKey))).limit(1) : [];
      if (existing && existing.requestHash === requestHash) return { ...existing, replayed: true };
      if (existing) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with different ticket details");
      throw E.conflict("TICKET_CREATE_CONFLICT", "Ticket could not be created; retry with a new request key");
    }
    await tx.insert(supportMessages).values({ ticketId: t.id, authorType: "RIDER", authorId: riderId, body: i.body.slice(0, 2000), idempotencyKey: idempotencyKey ?? null, requestHash });
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: `${priority === "URGENT" ? "🚨 " : ""}Rider ticket: ${i.category.replace(/_/g, " ").toLowerCase()}`, body: i.subject.slice(0, 120), data: { ticketId: t.id } });
    return { ...t, replayed: false };
  });
}

export const riderTickets = (riderId: string) => db.select().from(supportTickets).where(eq(supportTickets.riderId, riderId)).orderBy(desc(supportTickets.updatedAt)).limit(50);

export async function riderTicketDetail(riderId: string, id: string) {
  const [t] = await db.select().from(supportTickets).where(and(eq(supportTickets.id, id), eq(supportTickets.riderId, riderId)));
  if (!t) throw E.notFound("Ticket not found");
  const messages = await db.select().from(supportMessages).where(eq(supportMessages.ticketId, id)).orderBy(supportMessages.id);
  return { ticket: t, messages };
}

export async function riderReply(riderId: string, id: string, body: string, idempotencyKey?: string) {
  const requestHash = idempotencyKey ? sha256(JSON.stringify({ ticketId: id, body: body.trim() })) : null;
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(supportTickets).where(and(eq(supportTickets.id, id), eq(supportTickets.riderId, riderId))).for("update");
    if (!t) throw E.notFound("Ticket not found");
    if (t.status === "CLOSED") throw E.conflict("TICKET_CLOSED", "Ticket is closed. Open a new one.");
    if (idempotencyKey) {
      const [prior] = await tx.select({ id: supportMessages.id, requestHash: supportMessages.requestHash, ticketId: supportMessages.ticketId }).from(supportMessages)
        .where(and(eq(supportMessages.ticketId, id), eq(supportMessages.idempotencyKey, idempotencyKey))).limit(1);
      if (prior) {
        if (prior.requestHash !== requestHash) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with different reply content");
        return true;
      }
    }
    const [message] = await tx.insert(supportMessages).values({
      ticketId: id, authorType: "RIDER", authorId: riderId, body: body.trim().slice(0, 2000), idempotencyKey: idempotencyKey ?? null, requestHash,
    }).onConflictDoNothing().returning();
    if (!message) {
      const [collision] = await tx.select({ ticketId: supportMessages.ticketId, requestHash: supportMessages.requestHash })
        .from(supportMessages).where(eq(supportMessages.idempotencyKey, idempotencyKey ?? "")).limit(1);
      if (collision?.ticketId === id && collision.requestHash === requestHash) return true;
      throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used for a different reply");
    }
    await tx.update(supportTickets).set({ status: "OPEN", updatedAt: new Date() }).where(eq(supportTickets.id, id));
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Rider replied to support", body: `Ticket ${t.subject.slice(0, 100)}`, data: { ticketId: id } });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "ticket.replied", entityType: "ticket", entityId: id });
    return false;
  });
}

export async function riderCloseTicket(riderId: string, id: string) {
  const [updated] = await db.update(supportTickets).set({ status: "CLOSED", updatedAt: new Date() })
    .where(and(eq(supportTickets.id, id), eq(supportTickets.riderId, riderId), eq(supportTickets.status, "RESOLVED"))).returning();
  if (!updated) throw E.conflict("TICKET_NOT_RESOLVED", "Only a resolved ticket can be closed by the rider");
  await audit(db, { actorType: "RIDER", actorId: riderId, action: "ticket.closed", entityType: "ticket", entityId: id });
}
export async function adminTickets(status?: string) {
  const rows = await db.select({ t: supportTickets, name: riders.fullName, orderRef: deliveryTasks.orderRef }).from(supportTickets)
    .innerJoin(riders, eq(riders.id, supportTickets.riderId))
    .leftJoin(deliveryTasks, eq(deliveryTasks.id, supportTickets.taskId))
    .where(status ? eq(supportTickets.status, status) : undefined).orderBy(desc(supportTickets.updatedAt)).limit(100);
  return rows.map(({ t, name, orderRef }) => ({ ...t, riderName: name, orderRef }));
}

export async function adminTicketDetail(id: string) {
  const [row] = await db.select({ ticket: supportTickets, riderName: riders.fullName, orderRef: deliveryTasks.orderRef })
    .from(supportTickets).innerJoin(riders, eq(riders.id, supportTickets.riderId))
    .leftJoin(deliveryTasks, eq(deliveryTasks.id, supportTickets.taskId))
    .where(eq(supportTickets.id, id));
  const t = row?.ticket;
  if (!t) throw E.notFound("Ticket not found");
  const messages = await db.select().from(supportMessages).where(eq(supportMessages.ticketId, id)).orderBy(supportMessages.id);
  return { ticket: t, riderName: row.riderName, orderRef: row.orderRef, messages };
}

export async function adminReply(admin: { adminId: string }, id: string, body: string, status?: string, idempotencyKey?: string) {
  const messageBody = body?.trim() || (status ? `Ticket status updated to ${status.replace(/_/g, " ").toLowerCase()}.` : "");
  const requestHash = idempotencyKey ? sha256(JSON.stringify({ ticketId: id, body: body?.trim() ?? "", status: status ?? null })) : null;
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(supportTickets).where(eq(supportTickets.id, id)).for("update");
    if (!t) throw E.notFound("Ticket not found");
    if (idempotencyKey) {
      const [prior] = await tx.select({ id: supportMessages.id, requestHash: supportMessages.requestHash }).from(supportMessages)
        .where(and(eq(supportMessages.ticketId, id), eq(supportMessages.idempotencyKey, idempotencyKey))).limit(1);
      if (prior) {
        if (prior.requestHash !== requestHash) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with different ticket update");
        return;
      }
    }
    if (messageBody) {
      const [message] = await tx.insert(supportMessages).values({
        ticketId: id, authorType: "ADMIN", authorId: admin.adminId, body: messageBody.slice(0, 2000), idempotencyKey: idempotencyKey ?? null, requestHash,
      }).onConflictDoNothing().returning();
      if (!message && idempotencyKey) {
        const [collision] = await tx.select({ ticketId: supportMessages.ticketId, requestHash: supportMessages.requestHash })
          .from(supportMessages).where(eq(supportMessages.idempotencyKey, idempotencyKey)).limit(1);
        if (collision?.ticketId === id && collision.requestHash === requestHash) return;
        throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used for a different ticket update");
      }
    }
    await tx.update(supportTickets).set({ status: status ?? "IN_PROGRESS", updatedAt: new Date() }).where(eq(supportTickets.id, id));
    await notify(tx, { recipientType: "RIDER", recipientId: t.riderId, kind: "SUPPORT_REPLY", title: "Support replied", body: body?.slice(0, 100) || "Your ticket was updated", data: { ticketId: id } });
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "ticket.updated", entityType: "ticket", entityId: id, payload: { status } });
  });
}

/* ───────────────────────── Dashboard & live map ───────────────────────── */
export async function dashboard() {
  const cfg = await getDispatchConfig();
  const [tasks, rid, perf, delayed, offers, incidents, leaders, trend] = await Promise.all([
    db.execute(sql`SELECT status, count(*)::int AS n FROM delivery_tasks WHERE created_at > now() - interval '24 hours' OR status NOT IN ('DELIVERED','FAILED','CANCELLED') GROUP BY status`),
    db.execute(sql`SELECT a.status, count(*)::int AS n FROM rider_availability a JOIN delivery_riders r ON r.id = a.rider_id WHERE r.onboarding_status = 'APPROVED' GROUP BY a.status`),
    db.execute(sql`SELECT count(*) FILTER (WHERE status='DELIVERED')::int AS delivered,
        COALESCE(avg(extract(epoch FROM delivered_at - created_at)/60) FILTER (WHERE status='DELIVERED'),0)::float AS avg_total_min,
        COALESCE(avg(extract(epoch FROM picked_up_at - arrived_at)/60) FILTER (WHERE picked_up_at IS NOT NULL AND arrived_at IS NOT NULL),0)::float AS avg_pickup_wait_min,
        COALESCE(avg(((delivered_at - created_at) <= (${cfg.slaMinutes}::int * interval '1 minute'))::int) FILTER (WHERE status='DELIVERED'),0)::float AS on_time
      FROM delivery_tasks WHERE created_at > now() - interval '24 hours'`),
    db.execute(sql`SELECT count(*)::int AS n FROM delivery_tasks WHERE status NOT IN ('DELIVERED','FAILED','CANCELLED') AND created_at < now() - (${cfg.slaMinutes}::int * interval '1 minute')`),
    db.execute(sql`SELECT count(*) FILTER (WHERE status='EXPIRED')::int AS expired, count(*) FILTER (WHERE status='REJECTED')::int AS rejected, count(*)::int AS total FROM delivery_assignments WHERE offered_at > now() - interval '24 hours'`),
    db.execute(sql`SELECT severity, count(*)::int AS n FROM delivery_incidents WHERE status <> 'RESOLVED' GROUP BY severity`),
    db.execute(sql`SELECT r.id, r.full_name, count(*) FILTER (WHERE t.status='DELIVERED')::int AS delivered,
        COALESCE(avg(extract(epoch FROM t.delivered_at - t.accepted_at)/60) FILTER (WHERE t.status='DELIVERED'),0)::float AS avg_min,
        (SELECT COALESCE(count(*) FILTER (WHERE x.status IN ('ACCEPTED','COMPLETED'))::float / NULLIF(count(*) FILTER (WHERE x.status <> 'OFFERED'),0),0) FROM delivery_assignments x WHERE x.rider_id = r.id AND x.offered_at > now() - interval '7 days')::float AS acceptance
      FROM delivery_riders r LEFT JOIN delivery_tasks t ON t.rider_id = r.id AND t.created_at > now() - interval '7 days'
      WHERE r.onboarding_status='APPROVED' GROUP BY r.id ORDER BY delivered DESC, r.full_name LIMIT 8`),
    db.execute(sql`SELECT to_char(date_trunc('hour', created_at AT TIME ZONE 'Asia/Kolkata'),'HH24:00') AS h, count(*)::int AS n FROM delivery_tasks WHERE created_at > now() - interval '12 hours' GROUP BY 1 ORDER BY 1`),
  ]);
  const t = Object.fromEntries((tasks.rows as { status: string; n: number }[]).map((r) => [r.status, r.n]));
  const a = Object.fromEntries((rid.rows as { status: string; n: number }[]).map((r) => [r.status, r.n]));
  const p = perf.rows[0] as { delivered: number; avg_total_min: number; avg_pickup_wait_min: number; on_time: number };
  const o = offers.rows[0] as { expired: number; rejected: number; total: number };
  const activeStatuses = ["ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT", "PICKED_UP", "DELIVERING"];
  const sumOf = (keys: string[]) => keys.reduce((s, k) => s + (t[k] ?? 0), 0);
  const online = Object.entries(a).filter(([k]) => k !== "OFFLINE").reduce((s, [, n]) => s + n, 0);
  return {
    kpis: {
      activeDeliveries: sumOf(activeStatuses),
      unassigned: sumOf(["SEARCHING", "OFFERED", "UNASSIGNABLE", "AWAITING_MERCHANT"]),
      assignmentFailures: (t.UNASSIGNABLE ?? 0),
      delayed: (delayed.rows[0] as { n: number }).n,
      completed24h: t.DELIVERED ?? 0,
      cancelled24h: (t.CANCELLED ?? 0) + (t.FAILED ?? 0),
      ridersOnline: online,
      ridersAvailable: a.AVAILABLE ?? 0,
      ridersOnDelivery: Object.entries(a).filter(([k]) => ["ASSIGNED", "ARRIVING_AT_RESTAURANT", "AT_RESTAURANT", "PICKUP_CONFIRMED", "DELIVERING"].includes(k)).reduce((s, [, n]) => s + n, 0),
    },
    tasksByStatus: t,
    ridersByStatus: a,
    performance: { avgDeliveryMinutes: Math.round(p.avg_total_min * 10) / 10, avgPickupWaitMinutes: Math.round(p.avg_pickup_wait_min * 10) / 10, onTimeRate: p.on_time, offers24h: o.total, offersExpired24h: o.expired, offersRejected24h: o.rejected, slaMinutes: cfg.slaMinutes },
    openIncidents: Object.fromEntries((incidents.rows as { severity: string; n: number }[]).map((r) => [r.severity, r.n])),
    riderLeaders: (leaders.rows as { id: string; full_name: string | null; delivered: number; avg_min: number; acceptance: number }[]).map((r) => ({ id: r.id, name: r.full_name, delivered: r.delivered, avgMinutes: Math.round(r.avg_min), acceptance: r.acceptance })),
    ordersByHour: (trend.rows as { h: string; n: number }[]),
  };
}

export async function liveMap() {
  const cfg = await getDispatchConfig();
  const ridersRows = await db
    .select({ id: riders.id, name: riders.fullName, vehicle: riders.vehicleType, status: riderAvailability.status, taskId: riderAvailability.activeTaskId, lat: riderCurrentLocation.lat, lng: riderCurrentLocation.lng, at: riderCurrentLocation.recordedAt })
    .from(riderCurrentLocation).innerJoin(riders, eq(riders.id, riderCurrentLocation.riderId)).innerJoin(riderAvailability, eq(riderAvailability.riderId, riderCurrentLocation.riderId))
    .where(sql`${riderAvailability.status} <> 'OFFLINE'`);
  const tasks = await db.select().from(deliveryTasks).where(sql`${deliveryTasks.status} not in ('DELIVERED','FAILED','CANCELLED')`).limit(300);
  return {
    riders: ridersRows.map((r) => ({ ...r, stale: (Date.now() - r.at.getTime()) / 1000 > cfg.maxLocationAgeSec })),
    deliveries: tasks.map((t) => ({ id: t.id, orderRef: t.orderRef, status: t.status, restaurant: { name: t.restaurantName, lat: t.pickupLat, lng: t.pickupLng }, drop: { lat: t.dropLat, lng: t.dropLng, area: t.dropArea }, riderId: t.riderId, createdAt: t.createdAt })),
  };
}

/* ───────────────────────── Deliveries (admin) ───────────────────────── */
export async function adminListTasks(o: { status?: string; q?: string; restaurantId?: string; limit: number; offset: number }) {
  const conds = [];
  if (o.status === "ACTIVE") conds.push(sql`${deliveryTasks.status} not in ('DELIVERED','FAILED','CANCELLED')`);
  else if (o.status) conds.push(eq(deliveryTasks.status, o.status));
  if (o.restaurantId) conds.push(eq(deliveryTasks.restaurantId, o.restaurantId));
  if (o.q) {
    const like = `%${o.q.replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(deliveryTasks.orderRef, like), ilike(deliveryTasks.marketplaceOrderId, like), ilike(deliveryTasks.restaurantName, like))!);
  }
  const where = conds.length ? and(...conds) : undefined;
  const rows = await db.select({ t: deliveryTasks, rider: riders.fullName }).from(deliveryTasks).leftJoin(riders, eq(riders.id, deliveryTasks.riderId)).where(where).orderBy(desc(deliveryTasks.createdAt)).limit(o.limit).offset(o.offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks).where(where);
  const cfg = await getDispatchConfig();
  return {
    total: n,
    items: rows.map(({ t, rider }) => ({
      id: t.id, orderId: t.marketplaceOrderId, orderRef: t.orderRef, status: t.status, restaurantName: t.restaurantName, dropArea: t.dropArea, riderId: t.riderId, riderName: rider,
      distanceM: t.distanceM, createdAt: t.createdAt, offerCount: t.offerCount, paymentMode: t.paymentMode,
      delayed: !["DELIVERED", "FAILED", "CANCELLED"].includes(t.status) && Date.now() - t.createdAt.getTime() > cfg.slaMinutes * 60_000,
    })),
  };
}

export async function adminTaskDetail(id: string, canSeeCustomer: boolean) {
  const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, id));
  if (!t) throw E.notFound("Delivery not found");
  const events = await db.select().from(deliveryEvents).where(eq(deliveryEvents.taskId, id)).orderBy(desc(deliveryEvents.id)).limit(200);
  const assignments = await db.select({ a: deliveryAssignments, name: riders.fullName }).from(deliveryAssignmentTasks)
    .innerJoin(deliveryAssignments, eq(deliveryAssignments.id, deliveryAssignmentTasks.assignmentId))
    .innerJoin(riders, eq(riders.id, deliveryAssignments.riderId))
    .where(eq(deliveryAssignmentTasks.taskId, id)).orderBy(desc(deliveryAssignments.offeredAt));
  const batchTasks = assignments[0] ? await db.select({ id: deliveryTasks.id, orderRef: deliveryTasks.orderRef, status: deliveryTasks.status, dropArea: deliveryTasks.dropArea })
    .from(deliveryAssignmentTasks).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
    .where(eq(deliveryAssignmentTasks.assignmentId, assignments[0].a.id)).orderBy(deliveryAssignmentTasks.position) : [];
  const incidents = await db.select().from(deliveryIncidents).where(eq(deliveryIncidents.taskId, id)).orderBy(desc(deliveryIncidents.createdAt));
  const [rider] = t.riderId ? await db.select({ id: riders.id, name: riders.fullName, vehicle: riders.vehicleType, reg: riders.vehicleRegistration }).from(riders).where(eq(riders.id, t.riderId)) : [];
  const phone = decrypt(t.customerPhoneEnc);
  const { customerPhoneEnc: _enc, ...task } = t;
  void _enc;
  return {
    task: { ...task, customerPhone: canSeeCustomer ? phone : maskPhone(phone), dropAddress: canSeeCustomer ? t.dropAddress : `${t.dropArea} (address hidden)` },
    events, assignments: assignments.map(({ a, name }) => ({ ...a, riderName: name })), batchTasks, incidents, rider: rider ?? null,
  };
}

export async function listIncidents(status?: string) {
  const rows = await db.select({ i: deliveryIncidents, orderRef: deliveryTasks.orderRef, rider: riders.fullName }).from(deliveryIncidents)
    .leftJoin(deliveryTasks, eq(deliveryTasks.id, deliveryIncidents.taskId)).leftJoin(riders, eq(riders.id, deliveryIncidents.riderId))
    .where(status === "OPEN" ? sql`${deliveryIncidents.status} <> 'RESOLVED'` : status ? eq(deliveryIncidents.status, status) : undefined).orderBy(desc(deliveryIncidents.createdAt)).limit(100);
  return rows.map(({ i, orderRef, rider }) => ({ ...i, orderRef, riderName: rider }));
}

export async function updateIncident(admin: { adminId: string }, id: string, status: "ACKNOWLEDGED" | "ESCALATED" | "RESOLVED", resolution?: string) {
  if (status === "RESOLVED" && !resolution?.trim()) throw E.unprocessable("RESOLUTION_REQUIRED", "Resolution notes are required");
  const res = await db.update(deliveryIncidents).set({ status, resolution: resolution ?? null, resolvedBy: status === "RESOLVED" ? admin.adminId : null, resolvedAt: status === "RESOLVED" ? new Date() : null, updatedAt: new Date() }).where(and(eq(deliveryIncidents.id, id), sql`${deliveryIncidents.status} <> 'RESOLVED'`)).returning();
  if (!res.length) throw E.conflict("INVALID_STATE", "Incident not found or already resolved");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: `incident.${status.toLowerCase()}`, entityType: "incident", entityId: id, payload: { resolution } });
}

export async function listAudit(o: { entityType?: string; entityId?: string; limit: number; offset: number }) {
  const conds = [];
  if (o.entityType) conds.push(eq(auditLogs.entityType, o.entityType));
  if (o.entityId) conds.push(eq(auditLogs.entityId, o.entityId));
  return db.select().from(auditLogs).where(conds.length ? and(...conds) : undefined).orderBy(desc(auditLogs.id)).limit(o.limit).offset(o.offset);
}

export async function systemHealth() {
  const r = await db.execute(sql`SELECT
    (SELECT count(*)::int FROM outbound_events WHERE status='PENDING') AS outbound_pending,
    (SELECT count(*)::int FROM outbound_events WHERE status='FAILED') AS outbound_failed,
    (SELECT max(last_error) FROM outbound_events WHERE status='PENDING' AND attempts = 0) AS outbound_note,
    (SELECT count(*)::int FROM delivery_notifications WHERE status='FAILED') AS notif_failed,
    (SELECT count(*)::int FROM delivery_notifications WHERE status='NOT_CONFIGURED') AS notif_unconfigured,
    (SELECT count(*)::int FROM delivery_tasks WHERE status='UNASSIGNABLE') AS dispatch_failures,
    (SELECT count(*)::int FROM rider_availability a JOIN rider_current_location l ON l.rider_id = a.rider_id WHERE a.status <> 'OFFLINE' AND l.recorded_at < now() - interval '2 minutes') AS stale_gps,
    (SELECT count(*)::int FROM rider_payouts WHERE status='FAILED') AS payout_failed,
    (SELECT count(*)::int FROM delivery_audit_logs WHERE action='admin.login_failed' AND created_at > now() - interval '1 hour') AS admin_login_failures,
    (SELECT count(*)::int FROM rider_locations) AS location_rows`);
  const row = r.rows[0] as Record<string, number | string | null>;
  return {
    outbound: { pending: row.outbound_pending, failed: row.outbound_failed, note: row.outbound_note },
    notifications: { failed: row.notif_failed, notConfigured: row.notif_unconfigured },
    dispatchFailures: row.dispatch_failures, staleGpsRiders: row.stale_gps, payoutFailures: row.payout_failed, adminLoginFailures1h: row.admin_login_failures, locationRows: row.location_rows,
    integrations: {
      marketplaceInbound: !!process.env.MARKETPLACE_WEBHOOK_SECRET,
      marketplaceEventsOutbound: !!process.env.MARKETPLACE_EVENT_URL,
      merchantApi: !!process.env.MERCHANT_API_SECRET,
      sms: process.env.SMS_PROVIDER === "msg91" && !!process.env.MSG91_AUTH_KEY,
      push: pushConfigured(),
      routing: !!process.env.ROUTING_API_URL || process.env.SAVOUR_ENV === "development",
      devOtpEnabled: process.env.ALLOW_DEV_OTP === "true" && process.env.SAVOUR_ENV !== "production",
    },
  };
}

/* ───────────────────────── Configuration ───────────────────────── */
export async function getConfigBundle() {
  const [areas, zones, rules] = await Promise.all([
    db.select().from(serviceAreas).orderBy(serviceAreas.city), db.select().from(deliveryZones).orderBy(deliveryZones.name), db.select().from(compensationRules).orderBy(compensationRules.priority),
  ]);
  return { areas, zones, rules, dispatch: await getDispatchConfig() };
}

export async function upsertArea(admin: { adminId: string }, id: string | null, i: { city: string; state: string; name: string; status: string; centerLat: number; centerLng: number; radiusM: number; polygon?: [number, number][] | null }) {
  if (!["ACTIVE", "PAUSED", "DISABLED"].includes(i.status)) throw E.badRequest("Invalid status");
  const [a] = id
    ? await db.update(serviceAreas).set({ ...i, updatedAt: new Date() }).where(eq(serviceAreas.id, id)).returning()
    : await db.insert(serviceAreas).values(i).returning();
  if (!a) throw E.notFound("Area not found");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: id ? "area.updated" : "area.created", entityType: "service_area", entityId: a.id, payload: i });
  return a;
}

export async function upsertZone(admin: { adminId: string }, id: string | null, i: { serviceAreaId: string; name: string; status: string; centerLat: number; centerLng: number; radiusM: number; polygon?: [number, number][] | null }) {
  if (!["ACTIVE", "PAUSED", "DISABLED"].includes(i.status)) throw E.badRequest("Invalid status");
  const [z] = id ? await db.update(deliveryZones).set(i).where(eq(deliveryZones.id, id)).returning() : await db.insert(deliveryZones).values(i).returning();
  if (!z) throw E.notFound("Zone not found");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: id ? "zone.updated" : "zone.created", entityType: "zone", entityId: z.id, payload: i });
  return z;
}

export async function upsertRule(admin: { adminId: string }, id: string | null, i: { name: string; kind: CompRule["kind"]; params: unknown; priority: number; active: boolean; startsAt?: string | null; endsAt?: string | null; serviceAreaId?: string | null }) {
  const params = validateRuleParams(i.kind, i.params);
  const v = { name: i.name, kind: i.kind, params, priority: i.priority, active: i.active, startsAt: i.startsAt ? new Date(i.startsAt) : null, endsAt: i.endsAt ? new Date(i.endsAt) : null, serviceAreaId: i.serviceAreaId ?? null, createdBy: admin.adminId, updatedAt: new Date() };
  const [r] = id ? await db.update(compensationRules).set(v).where(eq(compensationRules.id, id)).returning() : await db.insert(compensationRules).values(v).returning();
  if (!r) throw E.notFound("Rule not found");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: id ? "comp_rule.updated" : "comp_rule.created", entityType: "compensation_rule", entityId: r.id, payload: v });
  return r;
}

export async function previewCompensation(i: { deliveryDistanceM: number; pickupDistanceM: number; at?: string }) {
  const rules = await loadRules(db);
  return computeCompensation(rules, { outcome: "DELIVERED", deliveryDistanceM: i.deliveryDistanceM, pickupDistanceM: i.pickupDistanceM, at: i.at ? new Date(i.at) : new Date() });
}
