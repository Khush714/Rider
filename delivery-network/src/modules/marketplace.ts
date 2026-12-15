import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveryEvents, deliveryIncidents, deliveryTasks, idempotencyKeys, riderAvailability, riders } from "@/db/schema";
import { CUSTOMER_STATUS_MAP, TERMINAL_TASK_STATUSES, type TaskStatus } from "@/lib/constants";
import { E, parse } from "@/lib/http";
import { deliveryOtp, encrypt, normalisePhone, trackingToken } from "@/lib/crypto";
import { etaSeconds, roadEstimateM, validCoord } from "@/lib/geo";
import { getDirections } from "./routing";
import { marketplaceCanCancel } from "@/lib/state-machine";
import { audit, emitOutbound, notify, recordEvent } from "./core";
import { getDispatchConfig } from "./config";
import { dispatchTask, type Task } from "./dispatch";
import { cancelTaskCore, currentRiderLocationFor } from "./lifecycle";
import { resolveServiceArea } from "./service-area";

const coord = z.object({ lat: z.number(), lng: z.number() }).refine((c) => validCoord(c.lat, c.lng), "Invalid coordinates");

/** Event contract v1 — Marketplace → Delivery. See docs/API.md. */
export const deliveryRequestSchema = z.object({
  eventId: z.string().min(8).max(100),
  version: z.literal(1),
  marketplaceOrderId: z.string().min(1).max(100),
  orderRef: z.string().min(3).max(40),
  restaurant: z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(120), address: z.string().min(3).max(300), notes: z.string().max(300).optional() }).and(coord),
  dropoff: z.object({
    address: z.string().min(3).max(400), area: z.string().min(2).max(100), instructions: z.string().max(300).optional(),
    customerName: z.string().min(1).max(100), customerPhone: z.string(),
  }).and(coord),
  readyAt: z.string().datetime().optional(),
  preparationMinutes: z.number().int().min(0).max(180).optional(),
  readyConfirmed: z.boolean().optional(),
  payment: z.object({ mode: z.enum(["PREPAID", "COD"]), codAmountPaise: z.number().int().min(0).default(0) }),
  customerDeliveryFeePaise: z.number().int().min(0).default(0), // informational only – independent of rider pay
  tipPaise: z.number().int().min(0).max(500_000).default(0),
  itemCount: z.number().int().min(1).max(200).default(1),
  priority: z.number().int().min(0).max(10).default(0),
  autoDispatch: z.boolean().default(true),
});
export type DeliveryRequest = z.infer<typeof deliveryRequestSchema>;

export async function createDelivery(raw: unknown, source: "MARKETPLACE" | "ADMIN_MANUAL", actor: { type: string; id?: string }, ip: string) {
  const r = parse(deliveryRequestSchema, raw);
  const phone = normalisePhone(r.dropoff.customerPhone);
  if (!phone) throw E.unprocessable("INVALID_CUSTOMER_PHONE", "Customer phone is invalid");
  if (r.payment.mode === "COD" && r.payment.codAmountPaise <= 0) throw E.unprocessable("INVALID_COD", "COD amount required");
  const cfg = await getDispatchConfig();

  const [existing] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.marketplaceOrderId, r.marketplaceOrderId)).limit(1);
  if (existing) {
    if (existing.restaurantId !== r.restaurant.id) throw E.conflict("ORDER_RESTAURANT_MISMATCH", "Order already registered for another restaurant");
    return { task: existing, replayed: true };
  }
  const pickupArea = await resolveServiceArea(r.restaurant);
  if (!pickupArea) throw E.unprocessable("OUT_OF_SERVICE_AREA", "Restaurant is outside every active Savour delivery area");
  const dropArea = await resolveServiceArea(r.dropoff, pickupArea.area.id);
  if (!dropArea) throw E.unprocessable("DROPOFF_OUTSIDE_SERVICE_AREA", "Delivery address is outside the service area");

  const now = new Date();
  const readyAt = r.readyConfirmed ? now : r.readyAt ? new Date(r.readyAt) : r.preparationMinutes !== undefined ? new Date(now.getTime() + r.preparationMinutes * 60_000) : null;
  const distanceM = roadEstimateM(r.restaurant, r.dropoff, cfg.circuityFactor);
  const status: TaskStatus = r.autoDispatch ? "SEARCHING" : "AWAITING_MERCHANT";

  const task = await db.transaction(async (tx) => {
    const [t] = await tx.insert(deliveryTasks).values({
      marketplaceOrderId: r.marketplaceOrderId, orderRef: r.orderRef, restaurantId: r.restaurant.id, restaurantName: r.restaurant.name,
      pickupLat: r.restaurant.lat, pickupLng: r.restaurant.lng, pickupAddress: r.restaurant.address, pickupNotes: r.restaurant.notes ?? null,
      dropLat: r.dropoff.lat, dropLng: r.dropoff.lng, dropAddress: r.dropoff.address, dropArea: r.dropoff.area, dropInstructions: r.dropoff.instructions ?? null,
      customerName: r.dropoff.customerName, customerPhoneEnc: encrypt(phone), status, serviceAreaId: pickupArea.area.id, zoneId: pickupArea.zoneId,
      readyAt, readyConfirmedAt: r.readyConfirmed ? now : null, paymentMode: r.payment.mode, codAmountPaise: r.payment.mode === "COD" ? r.payment.codAmountPaise : 0,
      customerFeePaise: r.customerDeliveryFeePaise, tipPaise: r.tipPaise, itemCount: r.itemCount, distanceM, priority: r.priority,
      nextDispatchAt: r.autoDispatch ? now : null, searchStartedAt: r.autoDispatch ? now : null, source,
    }).onConflictDoNothing({ target: deliveryTasks.marketplaceOrderId }).returning();
    if (!t) return null;
    await tx.insert(idempotencyKeys).values({ scope: "marketplace.delivery_request", key: r.eventId, requestHash: r.marketplaceOrderId, statusCode: 201 }).onConflictDoNothing();
    await recordEvent(tx, { taskId: t.id, type: "DELIVERY_REQUESTED", to: status, actorType: actor.type, actorId: actor.id, payload: { eventId: r.eventId, source, version: r.version } });
    await audit(tx, { actorType: actor.type, actorId: actor.id, action: "delivery.requested", entityType: "delivery_task", entityId: t.id, ip, payload: { orderId: r.marketplaceOrderId, source } });
    await emitOutbound(tx, t, "delivery.accepted", { trackingToken: trackingToken(t.id) });
    return t;
  });
  if (!task) {
    const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.marketplaceOrderId, r.marketplaceOrderId));
    return { task: t, replayed: true };
  }
  if (r.autoDispatch) await dispatchTask(task.id, { force: true }).catch(() => undefined);
  const [fresh] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, task.id));
  return { task: fresh, replayed: false };
}

export async function deliveryEligibility(q: { lat: number; lng: number; dropLat: number; dropLng: number }) {
  if (![q.lat, q.lng, q.dropLat, q.dropLng].every((n) => Number.isFinite(n)) || !validCoord(q.lat, q.lng) || !validCoord(q.dropLat, q.dropLng)) throw E.badRequest("Valid lat, lng, dropLat, dropLng required");
  const cfg = await getDispatchConfig();
  const pickup = await resolveServiceArea({ lat: q.lat, lng: q.lng });
  const drop = pickup ? await resolveServiceArea({ lat: q.dropLat, lng: q.dropLng }, pickup.area.id) : null;
  const eligible = !!pickup && !!drop;
  const distanceM = roadEstimateM({ lat: q.lat, lng: q.lng }, { lat: q.dropLat, lng: q.dropLng }, cfg.circuityFactor);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(riderAvailability).where(eq(riderAvailability.status, "AVAILABLE"));
  return {
    eligible,
    reason: eligible ? null : !pickup ? "RESTAURANT_OUTSIDE_SERVICE_AREA" : "DROPOFF_OUTSIDE_SERVICE_AREA",
    serviceArea: pickup ? { id: pickup.area.id, city: pickup.area.city, name: pickup.area.name } : null,
    estimatedDistanceM: distanceM,
    estimatedTripMinutes: Math.round(etaSeconds(distanceM, cfg.avgSpeedKmph) / 60),
    ridersAvailable: n > 0,
  };
}

/* ───────────────────────── Views ───────────────────────── */
/** ETA range bounds as a fraction of the base estimate. */
const ETA_RANGE = { live: { min: 0.80, max: 1.25 }, estimate: { min: 0.75, max: 1.35 } };

async function eta(task: Task, loc: { lat: number; lng: number } | null, cfg: Awaited<ReturnType<typeof getDispatchConfig>>) {
  if (!loc) return null;
  const toPickup = ["ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT"].includes(task.status);
  const target = toPickup ? { lat: task.pickupLat, lng: task.pickupLng } : { lat: task.dropLat, lng: task.dropLng };
  const wait = task.readyConfirmedAt || !task.readyAt ? 0 : Math.max(0, (task.readyAt.getTime() - Date.now()) / 1000);

  // Prefer live routing duration (traffic-aware); fall back to haversine estimate.
  let routeSec: number | null = null;
  let basis: "live_route" | "rider_location_estimate" = "rider_location_estimate";
  try {
    const route = await getDirections(loc, target);
    routeSec = route.durationSec;
    basis = "live_route";
  } catch {
    /* fall through to haversine estimate */
  }

  let baseSec: number;
  if (routeSec != null) {
    baseSec = Math.max(routeSec, wait) + (toPickup ? etaSeconds(task.distanceM, cfg.avgSpeedKmph) : 0);
  } else {
    const lt = etaSeconds(roadEstimateM(loc, target, cfg.circuityFactor), cfg.avgSpeedKmph);
    baseSec = Math.max(lt, wait) + (toPickup ? etaSeconds(task.distanceM, cfg.avgSpeedKmph) : 0);
  }

  const minutes = Math.max(1, Math.round(baseSec / 60));
  const range = basis === "live_route" ? ETA_RANGE.live : ETA_RANGE.estimate;
  return {
    minutes,
    minutesMin: Math.max(1, Math.round(minutes * range.min)),
    minutesMax: Math.round(minutes * range.max),
    basis,
    computedAt: new Date().toISOString(),
  };
}

export async function customerView(task: Task, opts: { includeOtp: boolean; includeCoords: boolean }) {
  const cfg = await getDispatchConfig();
  const s = task.status as TaskStatus;
  const assigned = !!task.riderId && ["ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT", "PICKED_UP", "DELIVERING", "DELIVERED"].includes(s);
  let rider = null;
  if (assigned) {
    const [r] = await db.select({ n: riders.fullName, v: riders.vehicleType, reg: riders.vehicleRegistration }).from(riders).where(eq(riders.id, task.riderId!));
    rider = { firstName: (r?.n ?? "Your rider").split(" ")[0], vehicleType: r?.v ?? null, vehicleLast4: r?.reg?.slice(-4) ?? null };
  }
  const loc = assigned && !TERMINAL_TASK_STATUSES.includes(s) ? await currentRiderLocationFor(task, cfg.maxLocationAgeSec * 2) : null;
  const events = await db.select({ type: deliveryEvents.type, to: deliveryEvents.toStatus, at: deliveryEvents.createdAt }).from(deliveryEvents).where(eq(deliveryEvents.taskId, task.id)).orderBy(asc(deliveryEvents.id));
  const milestones = [
    { key: "RIDER_ASSIGNED", at: task.acceptedAt }, { key: "RIDER_AT_RESTAURANT", at: task.arrivedAt },
    { key: "PICKED_UP", at: task.pickedUpAt }, { key: "DELIVERED", at: task.deliveredAt },
  ].filter((m) => m.at);
  const trackingExpected = assigned && !TERMINAL_TASK_STATUSES.includes(s);
  return {
    deliveryTaskId: task.id,
    marketplaceOrderId: task.marketplaceOrderId,
    deliveryStatus: s,
    customerStatus: CUSTOMER_STATUS_MAP[s],
    readyForPickup: !!task.readyConfirmedAt,
    rider,
    trackingAvailable: !!loc,
    trackingMessage: trackingExpected && !loc ? "Live tracking is temporarily unavailable" : null,
    riderLocation: loc ? { lat: loc.lat, lng: loc.lng, ageSec: loc.ageSec } : null, // never exposed to unauthorised parties; short-lived freshness only
    eta: loc ? await eta(task, loc, cfg) : null,
    milestones,
    cancelledReason: s === "CANCELLED" || s === "FAILED" ? task.terminalReason : null,
    ...(opts.includeCoords ? { restaurant: { name: task.restaurantName, lat: task.pickupLat, lng: task.pickupLng }, drop: { lat: task.dropLat, lng: task.dropLng } } : {}),
    ...(opts.includeOtp && !TERMINAL_TASK_STATUSES.includes(s) && assigned
      ? { deliveryOtp: deliveryOtp(task.id, task.otpVersion), otpExpiresAt: new Date(task.otpIssuedAt.getTime() + cfg.deliveryOtpTtlMin * 60_000).toISOString() }
      : {}),
    trackingToken: trackingToken(task.id),
    updatedAt: task.updatedAt,
    timelineCount: events.length,
  };
}

export async function getTaskByOrder(orderId: string, restaurantId?: string | null): Promise<Task> {
  const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.marketplaceOrderId, orderId)).limit(1);
  // Cross-restaurant access returns 404 – existence is not revealed.
  if (!t || (restaurantId && t.restaurantId !== restaurantId)) throw E.notFound("Delivery not found");
  return t;
}

export async function marketplaceCancel(orderId: string, reason: string, ip: string) {
  if (!reason?.trim()) throw E.unprocessable("REASON_REQUIRED", "Cancellation reason required");
  const t0 = await getTaskByOrder(orderId);
  await db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, t0.id)).for("update");
    if (task.status === "CANCELLED") return;
    if (!marketplaceCanCancel(task.status as TaskStatus)) throw E.conflict("CANNOT_CANCEL_AFTER_PICKUP", `Delivery is ${task.status}; cancellation after pickup must be coordinated with operations`);
    await cancelTaskCore(tx, task, { actorType: "MARKETPLACE", reason, initiator: "MARKETPLACE" });
    await audit(tx, { actorType: "MARKETPLACE", action: "delivery.cancelled", entityType: "delivery_task", entityId: task.id, ip, payload: { reason } });
  });
  return getTaskByOrder(orderId);
}

export async function refreshDeliveryOtp(orderId: string) {
  const t0 = await getTaskByOrder(orderId);
  const [t] = await db.update(deliveryTasks).set({ otpVersion: sql`${deliveryTasks.otpVersion} + 1`, otpAttempts: 0, otpIssuedAt: new Date() })
    .where(and(eq(deliveryTasks.id, t0.id), sql`${deliveryTasks.status} not in ('DELIVERED','FAILED','CANCELLED')`)).returning();
  if (!t) throw E.conflict("ALREADY_FINISHED", "Delivery already finished");
  await recordEvent(db, { taskId: t.id, type: "DELIVERY_OTP_REFRESHED", actorType: "MARKETPLACE" });
  return t;
}

/* ───────────────────────── Merchant (restaurant-scoped) ───────────────────────── */
export function merchantView(t: Task, rider: { firstName: string; vehicleType: string | null } | null) {
  return {
    deliveryTaskId: t.id, orderId: t.marketplaceOrderId, orderRef: t.orderRef, status: t.status, customerStatus: CUSTOMER_STATUS_MAP[t.status as TaskStatus],
    readyConfirmedAt: t.readyConfirmedAt, handoverConfirmedAt: t.handoverConfirmedAt, rider, riderArrivedAt: t.arrivedAt, pickedUpAt: t.pickedUpAt, deliveredAt: t.deliveredAt,
    awaitingRestaurantRequest: t.status === "AWAITING_MERCHANT", createdAt: t.createdAt, terminalReason: t.terminalReason,
  };
}

async function riderBrief(t: Task) {
  if (!t.riderId) return null;
  const [r] = await db.select({ n: riders.fullName, v: riders.vehicleType }).from(riders).where(eq(riders.id, t.riderId));
  return { firstName: (r?.n ?? "Rider").split(" ")[0], vehicleType: r?.v ?? null };
}

export async function merchantList(restaurantId: string, limit: number, active: boolean) {
  const rows = await db.select().from(deliveryTasks)
    .where(and(eq(deliveryTasks.restaurantId, restaurantId), active ? sql`${deliveryTasks.status} not in ('DELIVERED','FAILED','CANCELLED')` : undefined))
    .orderBy(desc(deliveryTasks.createdAt)).limit(limit);
  return Promise.all(rows.map(async (t) => merchantView(t, await riderBrief(t))));
}

export async function merchantGet(restaurantId: string, orderId: string) {
  const t = await getTaskByOrder(orderId, restaurantId);
  const incidents = await db.select({ id: deliveryIncidents.id, kind: deliveryIncidents.kind, status: deliveryIncidents.status, reason: deliveryIncidents.reason, createdAt: deliveryIncidents.createdAt }).from(deliveryIncidents).where(eq(deliveryIncidents.taskId, t.id));
  return { ...merchantView(t, await riderBrief(t)), exceptions: incidents.filter((i) => !["LOCATION_EXCEPTION"].includes(i.kind)) };
}

export async function merchantMarkReady(restaurantId: string, orderId: string) {
  const t0 = await getTaskByOrder(orderId, restaurantId);
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, t0.id)).for("update");
    if (TERMINAL_TASK_STATUSES.includes(t.status as TaskStatus)) throw E.conflict("ALREADY_FINISHED", "Delivery already finished");
    if (t.readyConfirmedAt) return;
    const now = new Date();
    const [u] = await tx.update(deliveryTasks).set({ readyConfirmedAt: now, readyAt: now, nextDispatchAt: t.status === "SEARCHING" ? now : t.nextDispatchAt, updatedAt: now }).where(eq(deliveryTasks.id, t.id)).returning();
    await recordEvent(tx, { taskId: t.id, type: "RESTAURANT_READY", actorType: "MERCHANT", actorId: restaurantId });
    await emitOutbound(tx, u, "delivery.ready_for_pickup", {});
    if (t.riderId) await notify(tx, { recipientType: "RIDER", recipientId: t.riderId, kind: "RESTAURANT_READY", title: "Order is ready", body: `${t.restaurantName} marked ${t.orderRef} ready for pickup`, data: { taskId: t.id } });
  });
  return merchantGet(restaurantId, orderId);
}

export async function merchantRequestDelivery(restaurantId: string, orderId: string) {
  const t0 = await getTaskByOrder(orderId, restaurantId);
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, t0.id)).for("update");
    if (t.status !== "AWAITING_MERCHANT") throw E.conflict("INVALID_STATE", "Delivery was already requested");
    const now = new Date();
    await tx.update(deliveryTasks).set({ status: "SEARCHING", nextDispatchAt: now, searchStartedAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, t.id));
    await recordEvent(tx, { taskId: t.id, type: "MERCHANT_REQUESTED_DELIVERY", from: "AWAITING_MERCHANT", to: "SEARCHING", actorType: "MERCHANT", actorId: restaurantId });
  });
  await dispatchTask(t0.id, { force: true }).catch(() => undefined);
  return merchantGet(restaurantId, orderId);
}

export async function merchantConfirmHandover(restaurantId: string, orderId: string) {
  const t = await getTaskByOrder(orderId, restaurantId);
  if (!["AT_RESTAURANT", "PICKED_UP", "DELIVERING"].includes(t.status)) throw E.conflict("INVALID_STATE", "No rider is at the restaurant for this order");
  await db.update(deliveryTasks).set({ handoverConfirmedAt: t.handoverConfirmedAt ?? new Date() }).where(eq(deliveryTasks.id, t.id));
  await recordEvent(db, { taskId: t.id, type: "MERCHANT_CONFIRMED_HANDOVER", actorType: "MERCHANT", actorId: restaurantId });
  return merchantGet(restaurantId, orderId);
}

export async function merchantEscalate(restaurantId: string, orderId: string, note: string) {
  if (!note?.trim()) throw E.unprocessable("NOTE_REQUIRED", "Describe the issue");
  const t = await getTaskByOrder(orderId, restaurantId);
  const [inc] = await db.insert(deliveryIncidents).values({ taskId: t.id, riderId: t.riderId, kind: "MERCHANT_ESCALATION", severity: "HIGH", status: "ESCALATED", reason: note.slice(0, 500), reportedByType: "MERCHANT", reportedById: restaurantId }).onConflictDoNothing().returning();
  await recordEvent(db, { taskId: t.id, type: "MERCHANT_ESCALATED", actorType: "MERCHANT", actorId: restaurantId, payload: { note: note.slice(0, 200) } });
  await notify(db, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Restaurant escalation", body: `${t.restaurantName} · ${t.orderRef}: ${note.slice(0, 120)}`, data: { taskId: t.id } });
  return { incidentId: inc?.id ?? null, alreadyOpen: !inc };
}
