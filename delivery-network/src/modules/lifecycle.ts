import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveryAssignmentTasks, deliveryAssignments, deliveryEvents, deliveryIncidents, deliveryTasks, riderCurrentLocation } from "@/db/schema";
import { EXCEPTION_REASONS, RIDER_OWNED_TASK_STATUSES, TERMINAL_TASK_STATUSES, type ExceptionReason, type TaskStatus } from "@/lib/constants";
import { ApiError, E, log, parse } from "@/lib/http";
import { decrypt, verifyDeliveryOtp } from "@/lib/crypto";
import { googleMapsNavUrl } from "@/lib/geo";
import { evaluateProximity } from "@/lib/proximity";
import { TASK_TRANSITIONS, canTransition, riderCanCancel, type TaskAction } from "@/lib/state-machine";
import { audit, emitOutbound, notify, recordEvent, type Tx } from "./core";
import { getDispatchConfig } from "./config";
import { dispatchTask, releaseTaskToPool, type Task } from "./dispatch";
import { creditTaskEarnings } from "./finance";
import { setRiderStatusTx } from "./rider-state";
import { putPrivateFile } from "./storage";
import { locationPointSchema } from "./availability";

const exceptionSchema = z.object({ code: z.enum(["GPS_UNAVAILABLE", "GPS_INACCURATE", "ADDRESS_PIN_INCORRECT", "LOCATION_MISMATCH"]), note: z.string().max(300).optional() });
export const actionInputSchema = z.object({
  location: locationPointSchema.optional(),
  exception: exceptionSchema.optional(),
  orderCode: z.string().max(12).optional(),
  otp: z.string().max(10).optional(),
  proofKey: z.string().max(100).optional(),
  codCollectedPaise: z.number().int().min(0).optional(),
});
export type ActionInput = z.infer<typeof actionInputSchema>;

/* ───────────────────────── Rider-safe views ───────────────────────── */
export function riderTaskView(t: Task, est?: number | null, pickupDistanceM?: number | null) {
  const pickedUp = ["PICKED_UP", "DELIVERING", "DELIVERED", "FAILED"].includes(t.status);
  return {
    id: t.id,
    orderRef: t.orderRef,
    status: t.status,
    restaurant: { name: t.restaurantName, address: t.pickupAddress, lat: t.pickupLat, lng: t.pickupLng, notes: t.pickupNotes, navUrl: googleMapsNavUrl({ lat: t.pickupLat, lng: t.pickupLng }) },
    // Customer address, coordinates and instructions are withheld until the order is picked up.
    drop: pickedUp
      ? { revealed: true, area: t.dropArea, address: t.dropAddress, lat: t.dropLat, lng: t.dropLng, instructions: t.dropInstructions, customerName: t.customerName, navUrl: googleMapsNavUrl({ lat: t.dropLat, lng: t.dropLng }) }
      : { revealed: false, area: t.dropArea },
    itemCount: t.itemCount,
    paymentMode: t.paymentMode,
    codAmountPaise: t.paymentMode === "COD" ? t.codAmountPaise : 0,
    tripDistanceM: t.distanceM,
    pickupDistanceM: pickupDistanceM ?? null,
    estCompensationPaise: est ?? null,
    readyConfirmed: !!t.readyConfirmedAt,
    readyAt: t.readyAt,
    acceptedAt: t.acceptedAt,
    arrivedAt: t.arrivedAt,
    pickedUpAt: t.pickedUpAt,
    deliveredAt: t.deliveredAt,
    otpRequired: true,
  };
}

export function offerView(a: typeof deliveryAssignments.$inferSelect, t: Task, orders = [t], orderEstimates: (number | null)[] = [a.estCompensationPaise]) {
  const scoreDetail = a.scoreDetail as { batchAddedMinutes?: number | null } | null;
  return {
    assignmentId: a.id,
    expiresAt: a.expiresAt,
    restaurant: { name: t.restaurantName, address: t.pickupAddress, lat: t.pickupLat, lng: t.pickupLng },
    dropArea: t.dropArea, // no customer name/phone/address at offer stage
    pickupDistanceM: a.pickupDistanceM,
    tripDistanceM: t.distanceM,
    estCompensationPaise: a.estCompensationPaise,
    itemCount: t.itemCount,
    paymentMode: t.paymentMode,
    codAmountPaise: t.paymentMode === "COD" ? t.codAmountPaise : 0,
    batchSize: orders.length,
    addedRouteMinutes: scoreDetail?.batchAddedMinutes ?? null,
    orders: orders.map((order, index) => ({
      taskId: order.id,
      orderRef: order.orderRef,
      dropArea: order.dropArea,
      tripDistanceM: order.distanceM,
      itemCount: order.itemCount,
      paymentMode: order.paymentMode,
      codAmountPaise: order.paymentMode === "COD" ? order.codAmountPaise : 0,
      estCompensationPaise: orderEstimates[index] ?? (orders.length === 1 ? a.estCompensationPaise : null),
    })),
  };
}

export async function getRiderCurrent(riderId: string) {
  const [offerRow] = await db
    .select({ a: deliveryAssignments, t: deliveryTasks })
    .from(deliveryAssignments)
    .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId))
    .where(and(eq(deliveryAssignments.riderId, riderId), eq(deliveryAssignments.status, "OFFERED"), sql`${deliveryAssignments.expiresAt} > now()`))
    .limit(1);
  const activeRows = await db.select({ a: deliveryAssignments, t: deliveryTasks, estimate: deliveryAssignmentTasks.estCompensationPaise })
    .from(deliveryAssignmentTasks)
    .innerJoin(deliveryAssignments, eq(deliveryAssignments.id, deliveryAssignmentTasks.assignmentId))
    .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
    .where(and(
      eq(deliveryAssignments.riderId, riderId),
      eq(deliveryAssignments.status, "ACCEPTED"),
      eq(deliveryAssignmentTasks.active, true),
      sql`${deliveryTasks.status} NOT IN ('DELIVERED','FAILED','CANCELLED')`,
    ))
    .orderBy(deliveryAssignmentTasks.position);
  const offerOrders = offerRow ? await db.select({ t: deliveryTasks, estimate: deliveryAssignmentTasks.estCompensationPaise }).from(deliveryAssignmentTasks)
    .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
    .where(and(eq(deliveryAssignmentTasks.assignmentId, offerRow.a.id), eq(deliveryAssignmentTasks.active, true)))
    .orderBy(deliveryAssignmentTasks.position) : [];
  const activeTasks = activeRows.map((row) => riderTaskView(row.t, row.estimate ?? row.a.estCompensationPaise, row.a.pickupDistanceM));
  return {
    offer: offerRow ? offerView(offerRow.a, offerRow.t, offerOrders.map((row) => row.t), offerOrders.map((row) => row.estimate)) : null,
    active: activeRows[0] ? { ...activeTasks[0], batchTasks: activeTasks } : null,
  };
}

async function lockOwnedTask(tx: Tx, riderId: string, taskId: string): Promise<Task> {
  const [t] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
  if (!t || t.riderId !== riderId) throw E.notFound("Delivery not found"); // never reveal other riders' tasks
  return t;
}

async function flagException(tx: Tx, task: Task, riderId: string, code: string, note: string | undefined, reason: string, loc?: { lat: number; lng: number } | null) {
  await tx.insert(deliveryIncidents).values({ taskId: task.id, riderId, kind: "LOCATION_EXCEPTION", severity: "LOW", reason: `${code}/${reason}${note ? `: ${note}` : ""}`, reportedByType: "RIDER", reportedById: riderId }).onConflictDoNothing();
  await audit(tx, { actorType: "RIDER", actorId: riderId, action: "delivery.location_exception", entityType: "delivery_task", entityId: task.id, payload: { code, reason, note, loc } });
}

function proximityOrThrow(
  input: ActionInput,
  target: { lat: number; lng: number },
  tol: number,
  cfg: Awaited<ReturnType<typeof getDispatchConfig>>,
) {
  const l = input.location;
  const res = evaluateProximity({
    location: l ? { lat: l.lat, lng: l.lng, accuracy: l.accuracy, recordedAt: l.recordedAt === undefined ? new Date() : new Date(l.recordedAt) } : null,
    target, toleranceM: tol, maxAgeSec: cfg.actionLocationMaxAgeSec, maxAccuracyM: cfg.maxLocationAccuracyM, exception: input.exception ?? null,
  });
  if (!res.ok) {
    throw E.unprocessable(
      res.error,
      res.error === "TOO_FAR" ? `You are ${res.distanceM} m away (limit ${res.toleranceM} m). Move closer, or report a location problem.` : "A fresh GPS fix is required. Enable GPS, or report a location problem to continue.",
      { distanceM: res.distanceM, toleranceM: res.toleranceM, exceptionAllowed: true },
    );
  }
  return res;
}

/* ───────────────────────── Rider task actions ───────────────────────── */
export async function riderAction(riderId: string, taskId: string, action: Exclude<TaskAction, "accept">, rawInput: unknown) {
  const input = parse(actionInputSchema, rawInput ?? {});
  const cfg = await getDispatchConfig();
  const tr = TASK_TRANSITIONS[action];
  let failure: ApiError | null = null;

  const result = await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, riderId, taskId);
    if (task.status === tr.to) return { task, idempotent: true };
    if (!canTransition(action, task.status as TaskStatus)) throw E.conflict("INVALID_TRANSITION", `Cannot ${action.replace(/_/g, " ")} while delivery is ${task.status}`, { currentStatus: task.status });
    const now = new Date();
    const patch: Partial<typeof deliveryTasks.$inferInsert> = { status: tr.to, updatedAt: now, version: sql`${deliveryTasks.version} + 1` as unknown as number };
    let evPayload: Record<string, unknown> = {};
    let flagged: { code: string; note?: string; reason: string } | null = null;
    const loc = input.location ?? null;

    if (action === "arrive_restaurant") {
      const p = proximityOrThrow(input, { lat: task.pickupLat, lng: task.pickupLng }, cfg.arrivalToleranceM, cfg);
      flagged = p.flagged; evPayload = { distanceM: p.distanceM };
      patch.arrivedAt = now;
    }
    if (action === "confirm_pickup") {
      const p = proximityOrThrow(input, { lat: task.pickupLat, lng: task.pickupLng }, cfg.pickupToleranceM, cfg);
      flagged = p.flagged; evPayload = { distanceM: p.distanceM };
      if (cfg.requireReadyForPickup && !task.readyConfirmedAt) throw E.conflict("RESTAURANT_NOT_READY", "The restaurant has not marked this order ready. Wait, or report 'restaurant not ready'.");
      const expected = task.orderRef.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase();
      if ((input.orderCode ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase() !== expected) throw E.unprocessable("ORDER_CODE_MISMATCH", "Order code does not match. Check the label on the package.");
      patch.pickedUpAt = now;
    }
    if (action === "complete") {
      if (task.otpAttempts >= cfg.otpMaxAttempts) throw new ApiError(429, "OTP_LOCKED", "Too many incorrect OTP attempts. Contact support to complete this delivery.");
      if (now.getTime() - task.otpIssuedAt.getTime() > cfg.deliveryOtpTtlMin * 60_000) throw E.gone("OTP_EXPIRED", "The delivery OTP expired. Ask the customer to refresh it in their app.");
      const p = proximityOrThrow(input, { lat: task.dropLat, lng: task.dropLng }, cfg.deliveryToleranceM, cfg);
      flagged = p.flagged; evPayload = { distanceM: p.distanceM };
      if (!input.otp || !verifyDeliveryOtp(task.id, task.otpVersion, input.otp)) {
        await tx.update(deliveryTasks).set({ otpAttempts: sql`${deliveryTasks.otpAttempts} + 1` }).where(eq(deliveryTasks.id, task.id));
        await recordEvent(tx, { taskId: task.id, type: "DELIVERY_OTP_FAILED", actorType: "RIDER", actorId: riderId, lat: loc?.lat, lng: loc?.lng, payload: { attempt: task.otpAttempts + 1 } });
        failure = E.unprocessable("OTP_INVALID", `Incorrect OTP. ${Math.max(0, cfg.otpMaxAttempts - task.otpAttempts - 1)} attempts left.`);
        return { task, idempotent: false };
      }
      if (cfg.requireProofPhoto) {
        if (!input.proofKey) throw E.unprocessable("PROOF_REQUIRED", "A proof-of-delivery photo is required");
      }
      if (input.proofKey) {
        const [ev] = await tx.select({ id: deliveryEvents.id }).from(deliveryEvents).where(and(eq(deliveryEvents.taskId, task.id), eq(deliveryEvents.type, "PROOF_UPLOADED"), sql`${deliveryEvents.payload}->>'key' = ${input.proofKey}`)).limit(1);
        if (!ev) throw E.unprocessable("PROOF_INVALID", "Proof photo not found for this delivery");
        patch.proofKey = input.proofKey;
      }
      if (task.paymentMode === "COD") {
        if (input.codCollectedPaise !== task.codAmountPaise) throw E.unprocessable("COD_AMOUNT_MISMATCH", `Collect exactly ₹${(task.codAmountPaise / 100).toFixed(2)} cash and confirm the amount`);
        patch.codCollectedPaise = input.codCollectedPaise;
      }
      patch.deliveredAt = now; patch.terminalAt = now; patch.completionMethod = "OTP";
    }

    const [updated] = await tx.update(deliveryTasks).set(patch).where(eq(deliveryTasks.id, task.id)).returning();
    if (flagged) await flagException(tx, task, riderId, flagged.code, flagged.note, flagged.reason, loc);
    const remainingBatch = action === "complete" && task.currentAssignmentId
      ? await tx.select({ id: deliveryTasks.id }).from(deliveryAssignmentTasks)
        .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
        .where(and(
          eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId),
          sql`${deliveryTasks.id} <> ${task.id}::uuid`,
          sql`${deliveryTasks.status} NOT IN ('DELIVERED','FAILED','CANCELLED')`,
        )).limit(1)
      : [];
    await setRiderStatusTx(tx, riderId, remainingBatch.length ? "DELIVERING" : tr.rider, { reason: remainingBatch.length ? "BATCH_REMAINS_ACTIVE" : action.toUpperCase(), taskId: remainingBatch[0]?.id ?? task.id });
    await recordEvent(tx, { taskId: task.id, type: action.toUpperCase(), from: task.status, to: tr.to, actorType: "RIDER", actorId: riderId, lat: loc?.lat, lng: loc?.lng, payload: { ...evPayload, locationException: flagged ?? undefined } });

    const topics: Partial<Record<typeof action, string>> = {
      start_pickup_route: "delivery.rider_en_route", arrive_restaurant: "delivery.rider_arrived", confirm_pickup: "delivery.picked_up",
      start_delivery: "delivery.out_for_delivery", complete: "delivery.completed",
    };
    await emitOutbound(tx, updated, topics[action]!, action === "complete" ? { deliveredAt: now.toISOString(), completionMethod: "OTP", codCollectedPaise: updated.codCollectedPaise } : {});
    if (action === "arrive_restaurant" || action === "confirm_pickup" || action === "complete") {
      await notify(tx, { recipientType: "MERCHANT", recipientId: task.restaurantId, kind: "MERCHANT_UPDATE", title: { arrive_restaurant: "Rider arrived", confirm_pickup: "Order picked up", complete: "Order delivered" }[action], body: `Order ${task.orderRef}`, data: { taskId: task.id, orderId: task.marketplaceOrderId } });
    }
    if (action === "confirm_pickup") await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "PICKUP_CONFIRMED", title: "Pickup confirmed", body: "Customer details are now unlocked." });
    if (action === "complete") {
      let pickupDistanceM = 0;
      if (task.currentAssignmentId) {
        const [a] = remainingBatch.length
          ? await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId))
          : await tx.update(deliveryAssignments).set({ status: "COMPLETED", endedAt: now }).where(eq(deliveryAssignments.id, task.currentAssignmentId)).returning();
        if (remainingBatch.length) await tx.update(deliveryAssignmentTasks).set({ active: false })
          .where(and(eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId), eq(deliveryAssignmentTasks.taskId, task.id)));
        pickupDistanceM = a?.pickupDistanceM ?? 0;
      }
      await creditTaskEarnings(tx, updated, riderId, "DELIVERED", pickupDistanceM, "SYSTEM");
      await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "DELIVERY_COMPLETED", title: "Delivery complete", body: `Order ${task.orderRef} delivered` });
    }
    return { task: updated, idempotent: false };
  });
  if (failure) throw failure;
  return riderTaskView(result.task);
}

export async function uploadProof(riderId: string, taskId: string, buf: Buffer) {
  const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId));
  if (!t || t.riderId !== riderId) throw E.notFound("Delivery not found");
  if (t.status !== "DELIVERING") throw E.conflict("INVALID_STATE", "Proof can only be added while delivering");
  const f = await putPrivateFile(buf, { allowPdf: false });
  await recordEvent(db, { taskId, type: "PROOF_UPLOADED", actorType: "RIDER", actorId: riderId, payload: { key: f.key, sha256: f.sha256 } });
  return { proofKey: f.key };
}

export async function customerContact(riderId: string, taskId: string, ip: string) {
  const [t] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId));
  if (!t || t.riderId !== riderId) throw E.notFound("Delivery not found");
  if (!["PICKED_UP", "DELIVERING"].includes(t.status)) throw E.forbidden("Customer contact unlocks after pickup", "CONTACT_LOCKED");
  await audit(db, { actorType: "RIDER", actorId: riderId, action: "contact.customer_viewed", entityType: "delivery_task", entityId: taskId, ip });
  return { mode: "direct", phone: decrypt(t.customerPhoneEnc), name: t.customerName };
}

/* ───────────────────────── Cancellation, exceptions, failure ───────────────────────── */
const RESTAURANT_FAULT = ["RESTAURANT_CLOSED", "RESTAURANT_CANNOT_FULFIL", "RESTAURANT_NOT_READY"];

export async function riderCancel(riderId: string, taskId: string, code: ExceptionReason, note?: string) {
  if (!(code in EXCEPTION_REASONS)) throw E.badRequest("Unknown reason");
  await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, riderId, taskId);
    if (!riderCanCancel(task.status as TaskStatus)) throw E.conflict("CANNOT_CANCEL", task.status === "PICKED_UP" || task.status === "DELIVERING" ? "You already have the order. Report an exception so operations can help." : "Delivery cannot be cancelled now");
    if (task.arrivedAt && RESTAURANT_FAULT.includes(code)) {
      const [a] = task.currentAssignmentId ? await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId)) : [];
      await creditTaskEarnings(tx, task, riderId, "CANCELLED_AFTER_ACCEPT", a?.pickupDistanceM ?? 0, "SYSTEM");
    }
    await tx.insert(deliveryIncidents).values({ taskId, riderId, kind: "RIDER_CANCELLATION", severity: EXCEPTION_REASONS[code].severity, status: "OPEN", reason: `${code}${note ? `: ${note}` : ""}`, reportedByType: "RIDER", reportedById: riderId }).onConflictDoNothing();
    await releaseTaskToPool(tx, task, { assignmentStatus: "CANCELLED", reason: `RIDER_CANCEL_${code}`, actorType: "RIDER", actorId: riderId, riderNext: code === "RIDER_VEHICLE_ISSUE" ? "TEMPORARILY_UNAVAILABLE" : "AVAILABLE" });
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Rider cancelled", body: `Order ${task.orderRef}: ${EXCEPTION_REASONS[code].label}`, data: { taskId } });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "delivery.rider_cancelled", entityType: "delivery_task", entityId: taskId, payload: { code, note } });
  });
  try { await dispatchTask(taskId, { force: true }); } catch (error) {
    log("error", "dispatch.rider_cancel_redispatch_failed", { taskId, err: error instanceof Error ? error.message : String(error) });
  }
}

export async function reportException(riderId: string, taskId: string, code: ExceptionReason, note?: string, location?: { lat: number; lng: number }) {
  if (!(code in EXCEPTION_REASONS)) throw E.badRequest("Unknown reason");
  return db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, riderId, taskId);
    if (TERMINAL_TASK_STATUSES.includes(task.status as TaskStatus)) throw E.conflict("INVALID_STATE", "Delivery already finished");
    const sev = EXCEPTION_REASONS[code].severity;
    const [inc] = await tx.insert(deliveryIncidents).values({
      taskId, riderId, kind: code, severity: sev, status: code === "EMERGENCY" ? "ESCALATED" : "OPEN", reason: note ?? EXCEPTION_REASONS[code].label, reportedByType: "RIDER", reportedById: riderId,
    }).onConflictDoNothing().returning();
    await recordEvent(tx, { taskId, type: "EXCEPTION_REPORTED", actorType: "RIDER", actorId: riderId, lat: location?.lat, lng: location?.lng, payload: { code, note } });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "delivery.exception", entityType: "delivery_task", entityId: taskId, payload: { code } });
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: `${sev === "CRITICAL" ? "🚨 " : ""}${EXCEPTION_REASONS[code].label}`, body: `Order ${task.orderRef}`, data: { taskId, incidentId: inc?.id } });
    if (code.startsWith("RESTAURANT")) await notify(tx, { recipientType: "MERCHANT", recipientId: task.restaurantId, kind: "MERCHANT_UPDATE", title: "Rider reported a problem", body: `${EXCEPTION_REASONS[code].label} · ${task.orderRef}`, data: { taskId, orderId: task.marketplaceOrderId } });
    await emitOutbound(tx, task, "delivery.exception", { code, label: EXCEPTION_REASONS[code].label });
    return { incidentId: inc?.id ?? null, alreadyReported: !inc };
  });
}

/** Customer unreachable / address incorrect: only after waiting, at the drop location. Marketplace decides refunds. */
export async function failDelivery(riderId: string, taskId: string, code: "CUSTOMER_UNREACHABLE" | "ADDRESS_INCORRECT", rawInput: unknown) {
  const input = parse(actionInputSchema, rawInput ?? {});
  const cfg = await getDispatchConfig();
  await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, riderId, taskId);
    if (task.status !== "DELIVERING") throw E.conflict("INVALID_STATE", "Delivery can only be failed while delivering");
    const [inc] = await tx.select().from(deliveryIncidents).where(and(eq(deliveryIncidents.taskId, taskId), eq(deliveryIncidents.kind, code))).orderBy(desc(deliveryIncidents.createdAt)).limit(1);
    if (!inc) throw E.conflict("EXCEPTION_REQUIRED", "Report the issue and try to contact the customer first");
    const waited = (Date.now() - inc.createdAt.getTime()) / 60_000;
    if (waited < cfg.customerWaitMinutes) throw E.conflict("WAIT_REQUIRED", `Please wait ${Math.ceil(cfg.customerWaitMinutes - waited)} more minute(s) before marking this failed`, { waitedMinutes: Math.floor(waited) });
    const p = proximityOrThrow(input, { lat: task.dropLat, lng: task.dropLng }, cfg.deliveryToleranceM, cfg);
    if (p.flagged) await flagException(tx, task, riderId, p.flagged.code, p.flagged.note, p.flagged.reason, input.location);
    const now = new Date();
    const [updated] = await tx.update(deliveryTasks).set({ status: "FAILED", terminalAt: now, terminalReason: code, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, taskId)).returning();
    const remainingBatch = task.currentAssignmentId ? await tx.select({ id: deliveryTasks.id }).from(deliveryAssignmentTasks)
      .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
      .where(and(
        eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId),
        sql`${deliveryTasks.id} <> ${task.id}::uuid`,
        sql`${deliveryTasks.status} NOT IN ('DELIVERED','FAILED','CANCELLED')`,
      )).limit(1) : [];
    if (task.currentAssignmentId && !remainingBatch.length) await tx.update(deliveryAssignments).set({ status: "COMPLETED", endedAt: now, reason: `FAILED_${code}` }).where(eq(deliveryAssignments.id, task.currentAssignmentId));
    if (task.currentAssignmentId && remainingBatch.length) await tx.update(deliveryAssignmentTasks).set({ active: false })
      .where(and(eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId), eq(deliveryAssignmentTasks.taskId, task.id)));
    const [a] = task.currentAssignmentId ? await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId)) : [];
    await creditTaskEarnings(tx, updated, riderId, "FAILED_CUSTOMER_FAULT", a?.pickupDistanceM ?? 0, "SYSTEM");
    await setRiderStatusTx(tx, riderId, remainingBatch.length ? "DELIVERING" : "AVAILABLE", { reason: remainingBatch.length ? "BATCH_REMAINS_ACTIVE" : "DELIVERY_FAILED", taskId: remainingBatch[0]?.id ?? taskId });
    await tx.update(deliveryIncidents).set({ status: "ESCALATED", updatedAt: now }).where(eq(deliveryIncidents.id, inc.id));
    await recordEvent(tx, { taskId, type: "DELIVERY_FAILED", from: "DELIVERING", to: "FAILED", actorType: "RIDER", actorId: riderId, lat: input.location?.lat, lng: input.location?.lng, payload: { code } });
    await emitOutbound(tx, updated, "delivery.failed", { reason: code, note: "Marketplace decides refund / re-delivery. Delivery network does not alter payment state." });
    await notify(tx, { recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Delivery failed", body: `${task.orderRef}: ${code.replace(/_/g, " ").toLowerCase()}`, data: { taskId } });
    await notify(tx, { recipientType: "MERCHANT", recipientId: task.restaurantId, kind: "MERCHANT_UPDATE", title: "Delivery failed", body: `${task.orderRef}: ${code.replace(/_/g, " ").toLowerCase()}`, data: { taskId, orderId: task.marketplaceOrderId } });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "delivery.failed", entityType: "delivery_task", entityId: taskId, payload: { code } });
  });
}

/** Shared by Marketplace cancel and admin cancel. Never touches payment state. */
export async function cancelTaskCore(
  tx: Tx,
  task: Task,
  o: { actorType: "MARKETPLACE" | "ADMIN"; actorId?: string; reason: string; initiator: string },
) {
  const now = new Date();
  if (TERMINAL_TASK_STATUSES.includes(task.status as TaskStatus)) throw E.conflict("ALREADY_FINISHED", `Delivery already ${task.status.toLowerCase()}`);
  let remainingBatch: Task[] = [];
  if (task.currentAssignmentId) {
    const [assignment] = await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId)).for("update");
    const links = await tx.select({ taskId: deliveryAssignmentTasks.taskId }).from(deliveryAssignmentTasks).where(eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId));
    const memberIds = links.map((link) => link.taskId).filter((taskId) => taskId !== task.id);
    remainingBatch = memberIds.length ? await tx.select().from(deliveryTasks).where(inArray(deliveryTasks.id, memberIds)).orderBy(deliveryTasks.id).for("update") : [];
    if (assignment?.status === "OFFERED") {
      await tx.update(deliveryAssignments).set({ status: "CANCELLED", endedAt: now, reason: `${o.initiator}_CANCEL` }).where(eq(deliveryAssignments.id, assignment.id));
      for (const sibling of remainingBatch) {
        await tx.update(deliveryTasks).set({ status: "SEARCHING", riderId: null, currentAssignmentId: null, nextDispatchAt: now, updatedAt: now }).where(and(eq(deliveryTasks.id, sibling.id), eq(deliveryTasks.currentAssignmentId, assignment.id)));
        await recordEvent(tx, { taskId: sibling.id, type: "BATCH_OFFER_CANCELLED", from: "OFFERED", to: "SEARCHING", actorType: o.actorType, actorId: o.actorId, payload: { reason: o.reason } });
      }
      if (assignment.riderId) await notify(tx, { recipientType: "RIDER", recipientId: assignment.riderId, kind: "OFFER_EXPIRED", title: "Batch offer withdrawn", body: "An order in this batch was cancelled; the complete offer is no longer available." });
      remainingBatch = [];
    } else if (assignment?.status === "ACCEPTED") {
      await tx.update(deliveryAssignmentTasks).set({ active: false }).where(and(eq(deliveryAssignmentTasks.assignmentId, assignment.id), eq(deliveryAssignmentTasks.taskId, task.id)));
      const activeSiblings = remainingBatch.filter((sibling) => !TERMINAL_TASK_STATUSES.includes(sibling.status as TaskStatus));
      remainingBatch = activeSiblings;
      if (!activeSiblings.length) {
        await tx.update(deliveryAssignments).set({ status: "CANCELLED", endedAt: now, reason: `${o.initiator}_CANCEL` }).where(eq(deliveryAssignments.id, assignment.id));
      }
    }
  }
  if (task.riderId) {
    if (task.arrivedAt) {
      const [a] = task.currentAssignmentId ? await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId)) : [];
      await creditTaskEarnings(tx, task, task.riderId, "CANCELLED_AFTER_ACCEPT", a?.pickupDistanceM ?? 0, o.actorId ?? "SYSTEM");
    }
    await setRiderStatusTx(tx, task.riderId, remainingBatch.length ? "DELIVERING" : "AVAILABLE", { reason: remainingBatch.length ? "BATCH_REMAINS_ACTIVE" : "TASK_CANCELLED", taskId: remainingBatch[0]?.id ?? task.id });
    await notify(tx, { recipientType: "RIDER", recipientId: task.riderId, kind: "ASSIGNMENT_CANCELLED", title: "Delivery cancelled", body: `Order ${task.orderRef} was cancelled (${o.reason}). Do not deliver.` });
  }
  const [updated] = await tx.update(deliveryTasks).set({ status: "CANCELLED", terminalAt: now, terminalReason: o.reason, currentAssignmentId: null, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, task.id)).returning();
  await recordEvent(tx, { taskId: task.id, type: "TASK_CANCELLED", from: task.status, to: "CANCELLED", actorType: o.actorType, actorId: o.actorId, payload: { reason: o.reason, initiator: o.initiator } });
  await emitOutbound(tx, updated, "delivery.cancelled", { reason: o.reason, initiator: o.initiator });
  await notify(tx, { recipientType: "MERCHANT", recipientId: task.restaurantId, kind: "MERCHANT_UPDATE", title: "Delivery cancelled", body: `Order ${task.orderRef}`, data: { taskId: task.id, orderId: task.marketplaceOrderId } });
  return updated;
}

export async function adminCancel(admin: { adminId: string }, taskId: string, reason: string, force: boolean, ip: string) {
  if (!reason?.trim()) throw E.unprocessable("REASON_REQUIRED", "A cancellation reason is required");
  await db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
    if (!task) throw E.notFound("Delivery not found");
    if (["PICKED_UP", "DELIVERING"].includes(task.status) && !force) throw E.conflict("RIDER_HAS_ORDER", "Rider already collected the order. Use force-cancel only after coordinating with Marketplace.");
    await cancelTaskCore(tx, task, { actorType: "ADMIN", actorId: admin.adminId, reason, initiator: "OPS" });
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "delivery.cancelled", entityType: "delivery_task", entityId: taskId, ip, payload: { reason, force } });
  });
}

/** Controlled, audited exception to OTP completion (e.g. customer lost phone, verified by support). */
export async function adminForceComplete(admin: { adminId: string }, taskId: string, reason: string, ip: string) {
  if (!reason?.trim() || reason.trim().length < 10) throw E.unprocessable("REASON_REQUIRED", "A detailed justification (min 10 characters) is required");
  await db.transaction(async (tx) => {
    const [task] = await tx.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).for("update");
    if (!task) throw E.notFound("Delivery not found");
    if (!["PICKED_UP", "DELIVERING"].includes(task.status) || !task.riderId) throw E.conflict("INVALID_STATE", "Only collected orders can be force-completed");
    const now = new Date();
    const [updated] = await tx.update(deliveryTasks).set({ status: "DELIVERED", deliveredAt: now, terminalAt: now, completionMethod: "ADMIN_EXCEPTION", terminalReason: reason, updatedAt: now, version: sql`${deliveryTasks.version} + 1` }).where(eq(deliveryTasks.id, taskId)).returning();
    const remainingBatch = task.currentAssignmentId ? await tx.select({ id: deliveryTasks.id }).from(deliveryAssignmentTasks)
      .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignmentTasks.taskId))
      .where(and(
        eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId),
        sql`${deliveryTasks.id} <> ${task.id}::uuid`,
        eq(deliveryAssignmentTasks.active, true),
        sql`${deliveryTasks.status} NOT IN ('DELIVERED','FAILED','CANCELLED')`,
      )).limit(1) : [];
    const [a] = task.currentAssignmentId
      ? remainingBatch.length
        ? await tx.select().from(deliveryAssignments).where(eq(deliveryAssignments.id, task.currentAssignmentId))
        : await tx.update(deliveryAssignments).set({ status: "COMPLETED", endedAt: now }).where(eq(deliveryAssignments.id, task.currentAssignmentId)).returning()
      : [];
    if (task.currentAssignmentId && remainingBatch.length) await tx.update(deliveryAssignmentTasks).set({ active: false })
      .where(and(eq(deliveryAssignmentTasks.assignmentId, task.currentAssignmentId), eq(deliveryAssignmentTasks.taskId, task.id)));
    await creditTaskEarnings(tx, updated, task.riderId, "DELIVERED", a?.pickupDistanceM ?? 0, admin.adminId);
    await setRiderStatusTx(tx, task.riderId, remainingBatch.length ? "DELIVERING" : "AVAILABLE", { reason: remainingBatch.length ? "BATCH_REMAINS_ACTIVE" : "ADMIN_FORCE_COMPLETE", taskId: remainingBatch[0]?.id ?? taskId });
    await recordEvent(tx, { taskId, type: "ADMIN_FORCE_COMPLETE", from: task.status, to: "DELIVERED", actorType: "ADMIN", actorId: admin.adminId, payload: { reason } });
    await emitOutbound(tx, updated, "delivery.completed", { deliveredAt: now.toISOString(), completionMethod: "ADMIN_EXCEPTION" });
    await tx.update(deliveryIncidents).set({ status: "RESOLVED", resolution: `Force-completed: ${reason}`, resolvedBy: admin.adminId, resolvedAt: now, updatedAt: now }).where(and(eq(deliveryIncidents.taskId, taskId), sql`${deliveryIncidents.status} <> 'RESOLVED'`));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "delivery.force_completed", entityType: "delivery_task", entityId: taskId, ip, payload: { reason, riderId: task.riderId } });
  });
}

export async function currentRiderLocationFor(task: Task, maxAgeSec: number) {
  if (!task.riderId || !RIDER_OWNED_TASK_STATUSES.includes(task.status as TaskStatus)) return null;
  const [l] = await db.select().from(riderCurrentLocation).where(eq(riderCurrentLocation.riderId, task.riderId));
  if (!l) return null;
  const age = (Date.now() - l.recordedAt.getTime()) / 1000;
  return age <= maxAgeSec ? { lat: l.lat, lng: l.lng, heading: l.heading, accuracyM: l.accuracyM, ageSec: Math.round(age), recordedAt: l.recordedAt } : null;
}
