import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { deliveryAssignmentTasks, deliveryAssignments, deliveryIncidents, deliveryTasks, riderAvailability, riders } from "@/db/schema";
import { E, log } from "@/lib/http";
import { boundingBox, haversineM } from "@/lib/geo";
import {
  evaluateEligibility,
  rankCandidates,
  searchRadiusForRound,
  type Candidate,
  type DispatchConfig,
  type DispatchTaskContext,
} from "@/lib/dispatch-core";
import { audit, emitOutbound, notify, recordEvent, type DbLike, type Tx } from "./core";
import { getDispatchConfig } from "./config";
import { setRiderStatusTx } from "./rider-state";
import { estimateCompensation, loadRules } from "./finance";
import { estimateBatchAddedMinutes, isBatchWithinRouteLimit } from "@/lib/phase4-core";

export type Task = typeof deliveryTasks.$inferSelect;
class SkipCandidate extends Error {}

type CandRow = {
  rider_id: string; vehicle_type: string | null; service_area_id: string | null; availability: string;
  last_assignment_ended_at: Date | null; status_changed_at: Date; lat: number; lng: number; accuracy_m: number | null;
  recorded_at: Date; active_n: number; open_offer: boolean; declined: boolean; acc_rate: number | null;
};

async function loadCandidates(d: DbLike, task: Task, f: { box?: ReturnType<typeof boundingBox>; riderId?: string }): Promise<Candidate[]> {
  const boxSql = f.box
    ? sql`AND l.lat BETWEEN ${f.box.minLat} AND ${f.box.maxLat} AND l.lng BETWEEN ${f.box.minLng} AND ${f.box.maxLng}`
    : sql``;
  const riderSql = f.riderId ? sql`AND r.id = ${f.riderId}::uuid` : sql``;
  const res = await d.execute(sql`
    SELECT r.id AS rider_id, r.vehicle_type, r.service_area_id, a.status AS availability,
      a.last_assignment_ended_at, a.status_changed_at, l.lat, l.lng, l.accuracy_m, l.recorded_at,
      (SELECT count(*)::int FROM delivery_assignments x WHERE x.rider_id = r.id AND x.status = 'ACCEPTED') AS active_n,
      EXISTS (SELECT 1 FROM delivery_assignments x WHERE x.rider_id = r.id AND x.status = 'OFFERED') AS open_offer,
      EXISTS (SELECT 1 FROM delivery_assignments x
        JOIN delivery_assignment_tasks member ON member.assignment_id = x.id
        WHERE x.rider_id = r.id AND member.task_id = ${task.id}::uuid
          AND x.status IN ('REJECTED','EXPIRED','CANCELLED')) AS declined,
      (SELECT CASE WHEN count(*) FILTER (WHERE NOT (x.status IN ('CANCELLED','REASSIGNED') AND x.responded_at IS NULL) AND x.status <> 'OFFERED') < 3 THEN NULL
         ELSE (count(*) FILTER (WHERE x.status IN ('ACCEPTED','COMPLETED') OR (x.status IN ('CANCELLED','REASSIGNED') AND x.responded_at IS NOT NULL)))::float
              / count(*) FILTER (WHERE NOT (x.status IN ('CANCELLED','REASSIGNED') AND x.responded_at IS NULL) AND x.status <> 'OFFERED') END
         FROM delivery_assignments x WHERE x.rider_id = r.id AND x.offered_at > now() - interval '30 days') AS acc_rate
    FROM delivery_riders r
    JOIN rider_availability a ON a.rider_id = r.id
    JOIN rider_current_location l ON l.rider_id = r.id
    WHERE r.onboarding_status = 'APPROVED' AND a.status = 'AVAILABLE' ${riderSql} ${boxSql}
    LIMIT 200`);
  const now = Date.now();
  return (res.rows as unknown as CandRow[]).map((r) => ({
    riderId: r.rider_id,
    lat: r.lat,
    lng: r.lng,
    locationAgeSec: Math.max(0, (now - new Date(r.recorded_at).getTime()) / 1000),
    accuracyM: r.accuracy_m,
    vehicleType: r.vehicle_type,
    serviceAreaId: r.service_area_id,
    availability: r.availability,
    approved: true,
    activeAssignments: r.active_n,
    hasOpenOffer: r.open_offer,
    previouslyDeclinedTask: r.declined,
    acceptanceRate: r.acc_rate ?? 0.8,
    idleSeconds: (now - new Date(r.last_assignment_ended_at ?? r.status_changed_at).getTime()) / 1000,
  }));
}

function taskContext(task: Task, cfg: DispatchConfig, radius: number): DispatchTaskContext {
  const now = Date.now();
  return {
    pickup: { lat: task.pickupLat, lng: task.pickupLng },
    serviceAreaId: task.serviceAreaId,
    readyInSec: task.readyConfirmedAt ? 0 : task.readyAt ? Math.max(0, (task.readyAt.getTime() - now) / 1000) : null,
    searchRadiusM: radius,
  };
}

async function findBatchPartner(tx: Tx, task: Task, cfg: DispatchConfig, now: Date) {
  const candidates = await tx.select().from(deliveryTasks).where(and(
    eq(deliveryTasks.restaurantId, task.restaurantId),
    eq(deliveryTasks.serviceAreaId, task.serviceAreaId),
    eq(deliveryTasks.status, "SEARCHING"),
    sql`${deliveryTasks.id} <> ${task.id}::uuid`,
    sql`(${deliveryTasks.nextDispatchAt} IS NULL OR ${deliveryTasks.nextDispatchAt} <= ${now})`,
    sql`(${deliveryTasks.readyConfirmedAt} IS NOT NULL OR ${deliveryTasks.readyAt} IS NULL OR ${deliveryTasks.readyAt} <= ${new Date(now.getTime() + cfg.dispatchLeadMinutes * 60_000)})`,
  )).orderBy(deliveryTasks.createdAt).limit(10);

  for (const candidate of candidates) {
    const [locked] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, candidate.id)).for("update", { skipLocked: true });
    if (!locked || locked.status !== "SEARCHING") continue;
    if (haversineM({ lat: task.pickupLat, lng: task.pickupLng }, { lat: locked.pickupLat, lng: locked.pickupLng }) > 50) continue;
    const addedMinutes = estimateBatchAddedMinutes(
      { lat: task.pickupLat, lng: task.pickupLng },
      { lat: task.dropLat, lng: task.dropLng },
      { lat: locked.dropLat, lng: locked.dropLng },
      cfg.avgSpeedKmph,
      cfg.circuityFactor,
    );
    if (isBatchWithinRouteLimit(addedMinutes)) return { task: locked, addedMinutes: Math.round(addedMinutes * 10) / 10 };
  }
  return null;
}

async function markUnassignable(tx: Tx, task: Task, why: string) {
  await tx.update(deliveryTasks).set({ status: "UNASSIGNABLE", currentAssignmentId: null, nextDispatchAt: null, updatedAt: new Date(), version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, task.id));
  await recordEvent(tx, { taskId: task.id, type: "DISPATCH_EXHAUSTED", from: task.status, to: "UNASSIGNABLE", actorType: "SYSTEM", payload: { why, offers: task.offerCount, rounds: task.dispatchRounds } });
  await tx.insert(deliveryIncidents).values({ taskId: task.id, kind: "DISPATCH_FAILURE", severity: "HIGH", reason: why, reportedByType: "SYSTEM" }).onConflictDoNothing();
  await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "No rider found", body: `Order ${task.orderRef} could not be assigned (${why}). Manual dispatch required.`, data: { taskId: task.id } });
  await emitOutbound(tx, { ...task, status: "UNASSIGNABLE" }, "delivery.unassignable", { reason: why });
  log("warn", "dispatch.exhausted", { taskId: task.id, why });
}

export type DispatchResult = { result: "OFFERED" | "NO_CANDIDATES" | "SKIPPED" | "UNASSIGNABLE"; riderId?: string };

/** Idempotent: only acts on SEARCHING tasks whose next_dispatch_at is due; holds a row lock on the task. */
export async function dispatchTask(taskId: string, opts: { force?: boolean } = {}): Promise<DispatchResult> {
  const cfg = await getDispatchConfig();
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update", { skipLocked: true });
    if (!task || task.status !== "SEARCHING") return { result: "SKIPPED" };
    const now = new Date();
    if (!opts.force && task.nextDispatchAt && task.nextDispatchAt > now) return { result: "SKIPPED" };

    const ctx0 = taskContext(task, cfg, cfg.searchRadiusM);
    if (!task.readyConfirmedAt && ctx0.readyInSec !== null && ctx0.readyInSec > cfg.dispatchLeadMinutes * 60) {
      const wait = Math.min(60, Math.ceil(ctx0.readyInSec - cfg.dispatchLeadMinutes * 60));
      await tx.update(deliveryTasks).set({ nextDispatchAt: new Date(now.getTime() + wait * 1000) }).where(eq(deliveryTasks.id, task.id));
      return { result: "SKIPPED" };
    }
    const started = task.searchStartedAt ?? now;
    if (task.offerCount >= cfg.maxOfferAttempts) { await markUnassignable(tx, task, "MAX_OFFER_ATTEMPTS"); return { result: "UNASSIGNABLE" }; }
    if (now.getTime() - started.getTime() > cfg.maxSearchMinutes * 60_000) { await markUnassignable(tx, task, "SEARCH_TIMEOUT"); return { result: "UNASSIGNABLE" }; }

    const radius = searchRadiusForRound(cfg, task.dispatchRounds);
    const ctx = taskContext(task, cfg, radius);
    const batchPartner = await findBatchPartner(tx, task, cfg, now);
    const cands = await loadCandidates(tx, task, { box: boundingBox(ctx.pickup, radius) });
    const { ranked, rejected } = rankCandidates(cands, ctx, cfg);
    const compensationRules = ranked.length > 0 ? await loadRules(tx) : [];

    for (const best of ranked.slice(0, 5)) {
      const members = batchPartner ? [task, batchPartner.task] : [task];
      const estimates = await Promise.all(members.map((member) => estimateCompensation(tx, member, best.pickupDistanceM, compensationRules)));
      const est = estimates.reduce((total, amount) => total + amount, 0);
      try {
        const [assignment] = await tx.transaction(async (sp) => {
          const [lock] = await sp.select().from(riderAvailability).where(and(eq(riderAvailability.riderId, best.riderId), eq(riderAvailability.status, "AVAILABLE"))).for("update", { skipLocked: true });
          if (!lock) throw new SkipCandidate();
          return sp.insert(deliveryAssignments).values({
            taskId: task.id, riderId: best.riderId, status: "OFFERED", source: "DISPATCH",
            expiresAt: new Date(now.getTime() + cfg.offerTimeoutSec * 1000),
            scoreDetail: { score: best.score, components: best.components, radius, round: task.dispatchRounds, considered: cands.length, ineligible: rejected.length, batchAddedMinutes: batchPartner?.addedMinutes ?? null },
            pickupDistanceM: best.pickupDistanceM, estCompensationPaise: est,
          }).returning();
        });
        await tx.insert(deliveryAssignmentTasks).values(members.map((member, position) => ({
          assignmentId: assignment.id, taskId: member.id, position, active: true, estCompensationPaise: estimates[position],
        }))).onConflictDoNothing({ target: [deliveryAssignmentTasks.assignmentId, deliveryAssignmentTasks.taskId] });
        for (const [position, member] of members.entries()) {
          await tx.update(deliveryAssignmentTasks).set({ estCompensationPaise: estimates[position] })
            .where(and(eq(deliveryAssignmentTasks.assignmentId, assignment.id), eq(deliveryAssignmentTasks.taskId, member.id)));
        }
        for (const member of members) {
          await tx.update(deliveryTasks).set({
            status: "OFFERED", currentAssignmentId: assignment.id, offerCount: member.id === task.id ? task.offerCount + 1 : member.offerCount + 1,
            dispatchRounds: member.id === task.id ? task.dispatchRounds + 1 : member.dispatchRounds + 1,
            nextDispatchAt: null, searchStartedAt: member.searchStartedAt ?? started, updatedAt: now, version: sql`${deliveryTasks.version} + 1`,
          }).where(eq(deliveryTasks.id, member.id));
          await recordEvent(tx, {
            taskId: member.id, type: batchPartner ? "BATCH_OFFER_CREATED" : "OFFER_CREATED", from: "SEARCHING", to: "OFFERED", actorType: "SYSTEM",
            payload: { assignmentId: assignment.id, riderId: best.riderId, pickupDistanceM: best.pickupDistanceM, expiresAt: assignment.expiresAt, batchSize: members.length, batchAddedMinutes: batchPartner?.addedMinutes ?? null },
          });
        }
        await notify(tx, {
          recipientType: "RIDER", recipientId: best.riderId, kind: "OFFER_NEW",
          title: batchPartner ? "Two-order delivery offer" : "New delivery offer",
          body: `${task.restaurantName} · ${(best.pickupDistanceM / 1000).toFixed(1)} km to pickup${batchPartner ? ` · +${batchPartner.addedMinutes} min route` : ""}`,
          data: { assignmentId: assignment.id, taskId: task.id, taskIds: members.map((member) => member.id), batchSize: members.length, addedRouteMinutes: batchPartner?.addedMinutes ?? null, expiresAt: assignment.expiresAt },
        });
        return { result: "OFFERED", riderId: best.riderId };
      } catch (e) {
        const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
        if (e instanceof SkipCandidate || code === "23505") continue;
        throw e;
      }
    }
    await tx.update(deliveryTasks).set({
      dispatchRounds: task.dispatchRounds + 1, searchStartedAt: started,
      nextDispatchAt: new Date(now.getTime() + cfg.retryDelaySec * 1000), updatedAt: now,
    }).where(eq(deliveryTasks.id, task.id));
    await recordEvent(tx, { taskId: task.id, type: "NO_ELIGIBLE_RIDER", actorType: "SYSTEM", payload: { round: task.dispatchRounds, radius, considered: cands.length, ineligible: rejected.length } });
    return { result: "NO_CANDIDATES" };
  });
}

/** Dispatch every SEARCHING task that is due (worker). */
export async function dispatchDueTasks(limit = 25) {
  const due = await db.select({ id: deliveryTasks.id }).from(deliveryTasks)
    .where(and(eq(deliveryTasks.status, "SEARCHING"), sql`(${deliveryTasks.nextDispatchAt} is null or ${deliveryTasks.nextDispatchAt} <= now())`))
    .orderBy(desc(deliveryTasks.priority), deliveryTasks.createdAt).limit(limit);
  const workerCount = Math.min(3, due.length);
  let nextIndex = 0;

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= due.length) return;

      const task = due[index];
      try {
        await dispatchTask(task.id);
      } catch (e) {
        log("error", "dispatch.failed", {
          taskId: task.id,
          err: (e as Error).message,
        });
      }
    }
  });

  await Promise.all(workers);
  return due.length;
}

/* ───────────────────────── Rider responses ───────────────────────── */
export async function respondToOffer(riderId: string, assignmentId: string, decision: "accept" | "reject", reason?: string) {
  let redispatchTaskIds: string[] = [];
  const out = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, assignmentId)).for("update");
    // 404 (not 403) for other riders' assignments: do not reveal existence.
    if (!a || a.riderId !== riderId) throw E.notFound("Offer not found");
    const links = await tx.select({ taskId: deliveryAssignmentTasks.taskId }).from(deliveryAssignmentTasks)
      .where(eq(deliveryAssignmentTasks.assignmentId, a.id)).orderBy(deliveryAssignmentTasks.position);
    const taskIds = links.length ? links.map((x) => x.taskId) : [a.taskId];
    const now = new Date();
    if (a.status === "ACCEPTED" && decision === "accept") return { status: "ACCEPTED" as const, taskId: a.taskId, taskIds, idempotent: true };
    if (a.status === "REJECTED" && decision === "reject") return { status: "REJECTED" as const, taskId: a.taskId, taskIds, idempotent: true };
    if (a.status !== "OFFERED") throw E.conflict("OFFER_NOT_ACTIVE", `This offer is no longer available (${a.status.toLowerCase()})`);
    if (a.expiresAt <= now) {
      await tx.update(deliveryAssignments).set({ status: "EXPIRED", endedAt: now, reason: "EXPIRED_BEFORE_RESPONSE" }).where(eq(deliveryAssignments.id, a.id));
      const members = await tx.select().from(deliveryTasks).where(inArray(deliveryTasks.id, taskIds)).orderBy(deliveryTasks.id).for("update");
      for (const task of members) {
        await tx.update(deliveryTasks).set({ status: "SEARCHING", currentAssignmentId: null, nextDispatchAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` })
          .where(and(eq(deliveryTasks.id, task.id), eq(deliveryTasks.currentAssignmentId, a.id)));
        await recordEvent(tx, { taskId: task.id, type: "OFFER_EXPIRED", from: "OFFERED", to: "SEARCHING", actorType: "SYSTEM", payload: { assignmentId: a.id } });
      }
      redispatchTaskIds = taskIds;
      return { status: "EXPIRED" as const, taskId: a.taskId, taskIds, idempotent: false };
    }
    const members = await tx.select().from(deliveryTasks).where(inArray(deliveryTasks.id, taskIds)).orderBy(deliveryTasks.id).for("update");
    if (members.length !== taskIds.length || members.some((task) => task.status !== "OFFERED" || task.currentAssignmentId !== a.id)) {
      throw E.conflict("OFFER_NOT_ACTIVE", "This delivery batch was reassigned");
    }
    const primaryTask = members.find((task) => task.id === a.taskId);
    if (!primaryTask) throw E.conflict("OFFER_NOT_ACTIVE", "This delivery batch was reassigned");

    if (decision === "reject") {
      await tx.update(deliveryAssignments).set({ status: "REJECTED", respondedAt: now, endedAt: now, reason: reason ?? "RIDER_REJECTED" }).where(eq(deliveryAssignments.id, a.id));
      for (const task of members) {
        await tx.update(deliveryTasks).set({ status: "SEARCHING", currentAssignmentId: null, nextDispatchAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, task.id));
        await recordEvent(tx, { taskId: task.id, type: "BATCH_OFFER_REJECTED", from: "OFFERED", to: "SEARCHING", actorType: "RIDER", actorId: riderId, payload: { assignmentId: a.id, reason, batchSize: members.length } });
      }
      redispatchTaskIds = taskIds;
      return { status: "REJECTED" as const, taskId: primaryTask.id, taskIds, idempotent: false };
    }

    const [av] = await tx.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId)).for("update");
    if (!av || av.status !== "AVAILABLE") throw E.conflict("RIDER_NOT_AVAILABLE", "You must be online and available to accept");
    await tx.update(deliveryAssignments).set({ status: "ACCEPTED", respondedAt: now }).where(eq(deliveryAssignments.id, a.id));
    const acceptedTasks: Task[] = [];
    for (const task of members) {
      const [updated] = await tx.update(deliveryTasks).set({ status: "ASSIGNED", riderId, acceptedAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` })
        .where(and(eq(deliveryTasks.id, task.id), eq(deliveryTasks.status, "OFFERED"), eq(deliveryTasks.currentAssignmentId, a.id))).returning();
      if (!updated) throw E.conflict("OFFER_NOT_ACTIVE", "This delivery batch was reassigned");
      acceptedTasks.push(updated);
      await recordEvent(tx, { taskId: task.id, type: "ASSIGNMENT_ACCEPTED", from: "OFFERED", to: "ASSIGNED", actorType: "RIDER", actorId: riderId, payload: { assignmentId: a.id, batchSize: members.length } });
    }
    await setRiderStatusTx(tx, riderId, "ASSIGNED", { reason: "OFFER_ACCEPTED", taskId: primaryTask.id, activeTaskId: primaryTask.id });
    const [r] = await tx.select({ n: riders.fullName, v: riders.vehicleType, reg: riders.vehicleRegistration }).from(riders).where(eq(riders.id, riderId));
    for (const task of acceptedTasks) {
      await emitOutbound(tx, task, "delivery.rider_assigned", { rider: { firstName: (r.n ?? "Rider").split(" ")[0], vehicleType: r.v, vehicleLast4: r.reg?.slice(-4) ?? null }, batchSize: acceptedTasks.length });
      await notify(tx, { recipientType: "MERCHANT", recipientId: task.restaurantId, kind: "MERCHANT_UPDATE", title: "Rider assigned", body: `A rider accepted order ${task.orderRef}`, data: { taskId: task.id, orderId: task.marketplaceOrderId } });
    }
    await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "ASSIGNMENT_CONFIRMED", title: acceptedTasks.length > 1 ? "Batch delivery confirmed" : "Delivery confirmed", body: `Head to ${primaryTask.restaurantName} · ${acceptedTasks.length} ${acceptedTasks.length === 1 ? "order" : "orders"}`, data: { taskIds, batchSize: acceptedTasks.length } });
    return { status: "ACCEPTED" as const, taskId: primaryTask.id, taskIds, idempotent: false };
  });
  for (const taskId of redispatchTaskIds) await dispatchTask(taskId, { force: true }).catch((e) => log("error", "dispatch.redispatch_failed", { taskId, err: (e as Error).message }));
  if (out.status === "EXPIRED") throw E.gone("OFFER_EXPIRED", "This offer expired before you responded");
  return out;
}

/** Offers past expiry → EXPIRED, task back to SEARCHING, then redispatch. Also warns about offers about to expire. */
export async function expireOffers() {
  const now = new Date();
  const soon = await db.select().from(deliveryAssignments).where(and(eq(deliveryAssignments.status, "OFFERED"), eq(deliveryAssignments.expiringNotified, false), sql`${deliveryAssignments.expiresAt} < now() + interval '12 seconds'`)).limit(50);
  for (const a of soon) {
    await db.transaction(async (tx) => {
      const [claimed] = await tx.update(deliveryAssignments)
        .set({ expiringNotified: true })
        .where(and(
          eq(deliveryAssignments.id, a.id),
          eq(deliveryAssignments.status, "OFFERED"),
          eq(deliveryAssignments.expiringNotified, false),
        ))
        .returning({ id: deliveryAssignments.id });
      if (!claimed) return;
      await notify(tx, { recipientType: "RIDER", recipientId: a.riderId, kind: "OFFER_EXPIRING", title: "Offer expiring", body: "Respond now or it will go to another rider", data: { assignmentId: a.id } });
    });
  }
  const due = await db.select().from(deliveryAssignments).where(and(eq(deliveryAssignments.status, "OFFERED"), lt(deliveryAssignments.expiresAt, now))).limit(50);
  for (const a of due) {
    let taskIds: string[] = [];
    await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, a.id)).for("update", { skipLocked: true });
      if (!cur || cur.status !== "OFFERED") return;
      const links = await tx.select({ taskId: deliveryAssignmentTasks.taskId }).from(deliveryAssignmentTasks).where(eq(deliveryAssignmentTasks.assignmentId, a.id));
      taskIds = links.length ? links.map((x) => x.taskId) : [a.taskId];
      await tx.update(deliveryAssignments).set({ status: "EXPIRED", endedAt: now, reason: "NO_RESPONSE" }).where(eq(deliveryAssignments.id, a.id));
      const members = await tx.select().from(deliveryTasks).where(inArray(deliveryTasks.id, taskIds)).orderBy(deliveryTasks.id).for("update");
      for (const member of members) {
        const res = await tx.update(deliveryTasks).set({ status: "SEARCHING", currentAssignmentId: null, nextDispatchAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` })
          .where(and(eq(deliveryTasks.id, member.id), eq(deliveryTasks.currentAssignmentId, a.id), eq(deliveryTasks.status, "OFFERED"))).returning({ id: deliveryTasks.id });
        if (res.length) await recordEvent(tx, { taskId: member.id, type: "OFFER_EXPIRED", from: "OFFERED", to: "SEARCHING", actorType: "SYSTEM", payload: { assignmentId: a.id, riderId: a.riderId } });
      }
      await notify(tx, { recipientType: "RIDER", recipientId: a.riderId, kind: "OFFER_EXPIRED", title: "Offer expired", body: "You didn't respond in time." });
      // Repeated non-response → park the rider so offers are not wasted on an unattended device.
      const last = await tx.select({ s: deliveryAssignments.status }).from(deliveryAssignments).where(eq(deliveryAssignments.riderId, a.riderId)).orderBy(desc(deliveryAssignments.offeredAt)).limit(3);
      if (last.length === 3 && last.every((x) => x.s === "EXPIRED")) {
        const [av] = await tx.select().from(riderAvailability).where(eq(riderAvailability.riderId, a.riderId)).for("update");
        if (av?.status === "AVAILABLE") {
          await setRiderStatusTx(tx, a.riderId, "TEMPORARILY_UNAVAILABLE", { reason: "AUTO_NO_RESPONSE" });
          await notify(tx, { recipientType: "RIDER", recipientId: a.riderId, kind: "ACCOUNT_UPDATE", title: "Paused due to missed offers", body: "Tap 'Resume' when you're ready to receive deliveries." });
        }
      }
    });
    for (const taskId of taskIds) await dispatchTask(taskId, { force: true }).catch((e) => log("error", "dispatch.redispatch_failed", { taskId, err: (e as Error).message }));
  }
  return due.length;
}

/** Release a rider's open offer (rider going offline/paused). Returns the task to redispatch. */
export async function releaseOpenOfferTx(tx: Tx, riderId: string, reason: string): Promise<string | null> {
  const [a] = await tx.select().from(deliveryAssignments).where(and(eq(deliveryAssignments.riderId, riderId), eq(deliveryAssignments.status, "OFFERED"))).for("update");
  if (!a) return null;
  const now = new Date();
  const links = await tx.select({ taskId: deliveryAssignmentTasks.taskId }).from(deliveryAssignmentTasks).where(eq(deliveryAssignmentTasks.assignmentId, a.id));
  const taskIds = links.length ? links.map((x) => x.taskId) : [a.taskId];
  await tx.update(deliveryAssignments).set({ status: "REJECTED", respondedAt: now, endedAt: now, reason }).where(eq(deliveryAssignments.id, a.id));
  for (const taskId of taskIds) {
    await tx.update(deliveryTasks).set({ status: "SEARCHING", currentAssignmentId: null, nextDispatchAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(and(eq(deliveryTasks.id, taskId), eq(deliveryTasks.currentAssignmentId, a.id)));
    await recordEvent(tx, { taskId, type: "OFFER_RELEASED", from: "OFFERED", to: "SEARCHING", actorType: "SYSTEM", payload: { reason, riderId } });
  }
  return a.taskId;
}

/** Take a task away from its current rider/assignment and return it to the dispatch pool. Caller holds task lock. */
export async function releaseTaskToPool(tx: Tx, task: Task, o: { assignmentStatus: "CANCELLED" | "REASSIGNED"; reason: string; actorType: string; actorId?: string; riderNext?: "AVAILABLE" | "TEMPORARILY_UNAVAILABLE" }) {
  const now = new Date();
  let taskIds = [task.id];
  if (task.currentAssignmentId) {
    const links = await tx.select({ taskId: deliveryAssignmentTasks.taskId }).from(deliveryAssignmentTasks).where(eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId));
    if (links.length) taskIds = links.map((x) => x.taskId);
    await tx.update(deliveryAssignments).set({ status: o.assignmentStatus, endedAt: now, reason: o.reason }).where(and(eq(deliveryAssignments.id, task.currentAssignmentId), sql`${deliveryAssignments.status} in ('OFFERED','ACCEPTED')`));
  }
  if (task.riderId) await setRiderStatusTx(tx, task.riderId, o.riderNext ?? "AVAILABLE", { reason: o.reason, taskId: task.id });
  for (const taskId of taskIds) {
    const [member] = taskId === task.id ? [task] : await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
    if (!member || ["DELIVERED", "FAILED", "CANCELLED"].includes(member.status)) continue;
    await tx.update(deliveryTasks).set({
      status: "SEARCHING", riderId: null, currentAssignmentId: null, nextDispatchAt: now, dispatchRounds: 0, offerCount: 0, searchStartedAt: now,
      updatedAt: now, version: sql`${deliveryTasks.version} + 1`,
    }).where(eq(deliveryTasks.id, taskId));
    await recordEvent(tx, { taskId, type: "TASK_RELEASED", from: member.status, to: "SEARCHING", actorType: o.actorType, actorId: o.actorId, payload: { reason: o.reason, previousRiderId: task.riderId } });
  }
  if (task.riderId) await notify(tx, { recipientType: "RIDER", recipientId: task.riderId, kind: "ASSIGNMENT_CANCELLED", title: "Delivery reassigned", body: `Order ${task.orderRef} was taken off you (${o.reason.toLowerCase().replace(/_/g, " ")}).` });
  await emitOutbound(tx, { ...task, status: "SEARCHING" }, "delivery.rider_released", { reason: o.reason });
}

/* ───────────────────────── Admin dispatch ───────────────────────── */
export async function eligibleRidersForTask(taskId: string) {
  const cfg = await getDispatchConfig();
  const [task] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).limit(1);
  if (!task) throw E.notFound("Delivery not found");
  const ctx = taskContext(task, cfg, cfg.maxSearchRadiusM);
  const cands = await loadCandidates(db, task, { box: boundingBox(ctx.pickup, cfg.maxSearchRadiusM) });
  const { ranked, rejected } = rankCandidates(cands, ctx, cfg);
  const names = await db.select({ id: riders.id, n: riders.fullName, v: riders.vehicleType }).from(riders);
  const nm = new Map(names.map((x) => [x.id, x]));
  return {
    eligible: ranked.map((r) => ({ riderId: r.riderId, name: nm.get(r.riderId)?.n, vehicleType: nm.get(r.riderId)?.v, pickupDistanceM: r.pickupDistanceM, score: r.score, scoreComponents: r.components })),
    ineligible: rejected.map((r) => ({ riderId: r.riderId, name: nm.get(r.riderId)?.n, reasons: r.reasons })),
  };
}

export async function manualAssign(admin: { adminId: string }, taskId: string, riderId: string, reason: string, ip: string) {
  if (!reason.trim()) throw E.unprocessable("REASON_REQUIRED", "A reason is required for manual dispatch");
  const cfg = await getDispatchConfig();
  await db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
    if (!task) throw E.notFound("Delivery not found");
    if (!["SEARCHING", "UNASSIGNABLE", "OFFERED", "ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT"].includes(task.status)) throw E.conflict("INVALID_STATE", `Cannot dispatch a delivery that is ${task.status}`);
    if (task.riderId === riderId) throw E.conflict("SAME_RIDER", "Rider already owns this delivery");
    const [cand] = await loadCandidates(tx, task, { riderId });
    if (!cand) throw E.unprocessable("INELIGIBLE_RIDER", "Rider is not online, available and located", { reasons: ["NOT_AVAILABLE_OR_NO_LOCATION"] });
    const ev = evaluateEligibility(cand, taskContext(task, cfg, cfg.maxSearchRadiusM), cfg);
    if (!ev.eligible) throw E.unprocessable("INELIGIBLE_RIDER", "Rider does not meet dispatch constraints", { reasons: ev.reasons });
    if (task.status === "OFFERED" || task.riderId) {
      await releaseTaskToPool(tx, task, { assignmentStatus: task.status === "OFFERED" ? "CANCELLED" : "REASSIGNED", reason: "ADMIN_REASSIGN", actorType: "ADMIN", actorId: admin.adminId });
    }
    const now = new Date();
    const [lock] = await tx.select().from(riderAvailability).where(and(eq(riderAvailability.riderId, riderId), eq(riderAvailability.status, "AVAILABLE"))).for("update");
    if (!lock) throw E.conflict("RIDER_NOT_AVAILABLE", "Rider is no longer available");
    const est = await estimateCompensation(tx, task, ev.pickupDistanceM);
    const [assignment] = await tx.insert(deliveryAssignments).values({
      taskId, riderId, status: "OFFERED", source: "ADMIN", createdBy: admin.adminId, expiresAt: new Date(now.getTime() + cfg.offerTimeoutSec * 1000),
      pickupDistanceM: Math.round(ev.pickupDistanceM), estCompensationPaise: est, reason,
    }).returning();
    await tx.insert(deliveryAssignmentTasks).values({ assignmentId: assignment.id, taskId, position: 0, active: true })
      .onConflictDoNothing({ target: [deliveryAssignmentTasks.assignmentId, deliveryAssignmentTasks.taskId] });
    await tx.update(deliveryTasks).set({ status: "OFFERED", currentAssignmentId: assignment.id, nextDispatchAt: null, offerCount: sql`${deliveryTasks.offerCount} + 1`, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, taskId));
    await recordEvent(tx, { taskId, type: "MANUAL_OFFER", from: task.status, to: "OFFERED", actorType: "ADMIN", actorId: admin.adminId, payload: { riderId, reason, assignmentId: assignment.id } });
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "delivery.manual_dispatch", entityType: "delivery_task", entityId: taskId, ip, payload: { riderId, reason } });
    await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "OFFER_NEW", title: "New delivery offer", body: `${task.restaurantName} · dispatched by operations`, data: { assignmentId: assignment.id, taskId, expiresAt: assignment.expiresAt } });
  });
}

export async function redispatch(admin: { adminId: string }, taskId: string, ip: string) {
  await db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
    if (!task) throw E.notFound("Delivery not found");
    if (!["UNASSIGNABLE", "SEARCHING"].includes(task.status)) throw E.conflict("INVALID_STATE", "Only unassigned deliveries can be re-dispatched");
    const now = new Date();
    await tx.update(deliveryTasks).set({ status: "SEARCHING", dispatchRounds: 0, offerCount: 0, searchStartedAt: now, nextDispatchAt: now, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, taskId));
    await recordEvent(tx, { taskId, type: "REDISPATCH_REQUESTED", from: task.status, to: "SEARCHING", actorType: "ADMIN", actorId: admin.adminId });
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "delivery.redispatch", entityType: "delivery_task", entityId: taskId, ip });
  });
  return dispatchTask(taskId, { force: true });
}
