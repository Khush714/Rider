import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminUsers, compensationRules, deliveryTasks, ledgerAdjustments, payoutBatches, riderCashHandovers, riderLedger, riderPayouts, riders } from "@/db/schema";
import { E } from "@/lib/http";
import { computeCompensation, type CompOutcome, type CompRule } from "@/lib/compensation-core";
import type { AdminRole, LedgerKind } from "@/lib/constants";
import { audit, notify, type DbLike, type Tx } from "./core";
import { getDispatchConfig } from "./config";
import { decrypt } from "@/lib/crypto";
import { payoutProviderConfigured, submitOrCheckProviderPayout } from "./payout-provider";
import { creditConfiguredIncentives } from "./rider-phase3";

export async function loadRules(d: DbLike): Promise<CompRule[]> {
  const rows = await d.select().from(compensationRules).where(eq(compensationRules.active, true));
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind as CompRule["kind"], params: r.params, priority: r.priority, active: r.active, serviceAreaId: r.serviceAreaId, startsAt: r.startsAt, endsAt: r.endsAt }));
}

export async function estimateCompensation(
  d: DbLike,
  task: { distanceM: number; serviceAreaId: string },
  pickupDistanceM: number,
  cachedRules?: CompRule[],
) {
  const rules = cachedRules ?? await loadRules(d);

  return computeCompensation(rules, {
    outcome: "DELIVERED",
    deliveryDistanceM: task.distanceM,
    pickupDistanceM,
    at: new Date(),
    serviceAreaId: task.serviceAreaId,
  }).totalPaise;
}

const KIND_MAP: Record<string, LedgerKind> = {
  BASE: "DELIVERY_BASE", PER_KM: "DELIVERY_DISTANCE", PEAK: "INCENTIVE_PEAK", CAMPAIGN: "INCENTIVE_CAMPAIGN", CANCELLATION: "CANCELLATION_COMP",
};

/** Writes immutable ledger lines for a task outcome. Duplicate-safe via idempotency keys. */
export async function creditTaskEarnings(
  tx: Tx,
  task: { id: string; orderRef: string; distanceM: number; serviceAreaId: string; tipPaise: number },
  riderId: string,
  outcome: CompOutcome,
  pickupDistanceM: number,
  createdBy: string,
) {
  const cfg = await getDispatchConfig();
  const rules = await loadRules(tx);
  const result = computeCompensation(rules, { outcome, deliveryDistanceM: task.distanceM, pickupDistanceM, at: new Date(), serviceAreaId: task.serviceAreaId });
  const availableAt = new Date(Date.now() + cfg.earningsHoldHours * 3600_000);
  const lines = result.lines.map((l) => ({
    riderId, taskId: task.id, kind: KIND_MAP[l.kind], amountPaise: l.amountPaise, availableAt,
    idempotencyKey: `task:${task.id}:${outcome}:${l.ruleId}`, description: `${l.label} · ${task.orderRef}`,
    breakdown: { ruleId: l.ruleId, outcome, deliveryDistanceM: task.distanceM, pickupDistanceM }, refType: "delivery_task", refId: task.id, createdBy,
  }));
  if (outcome === "DELIVERED" && task.tipPaise > 0) {
    lines.push({ riderId, taskId: task.id, kind: "TIP", amountPaise: task.tipPaise, availableAt, idempotencyKey: `task:${task.id}:tip`, description: `Customer tip · ${task.orderRef}`, breakdown: { ruleId: "", outcome, deliveryDistanceM: task.distanceM, pickupDistanceM }, refType: "delivery_task", refId: task.id, createdBy });
  }
  if (lines.length) {
    await tx.insert(riderLedger).values(lines).onConflictDoNothing({ target: riderLedger.idempotencyKey });
    const total = lines.reduce((s, l) => s + l.amountPaise, 0);
    await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "EARNINGS_CREDITED", title: `+₹${(total / 100).toFixed(2)} earned`, body: task.orderRef, data: { taskId: task.id, amountPaise: total } });
  }
  if (outcome === "DELIVERED") await creditConfiguredIncentives(tx, riderId, new Date());
  return result;
}

/* ───────────────────────── Balances & reports ───────────────────────── */
export async function balances(riderId: string) {
  const r = await db.execute(sql`SELECT
      COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'PAYOUT' AND available_at > now()),0)::text AS pending,
      COALESCE(sum(amount_paise) FILTER (WHERE available_at <= now()),0)::text AS available,
      COALESCE(-sum(amount_paise) FILTER (WHERE kind = 'PAYOUT'),0)::text AS paid,
      COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'PAYOUT'),0)::text AS lifetime
    FROM rider_earnings_ledger WHERE rider_id = ${riderId}::uuid`);
  const row = r.rows[0] as { pending: string; available: string; paid: string; lifetime: string };
  const res = await db.execute(sql`SELECT COALESCE(sum(amount_paise),0)::text AS reserved FROM rider_payouts WHERE rider_id = ${riderId}::uuid AND status IN ('REQUESTED','APPROVED','PROCESSING')`);
  const reserved = Number((res.rows[0] as { reserved: string }).reserved);
  const available = Number(row.available);
  return { pendingPaise: Number(row.pending), payablePaise: available - reserved, reservedPaise: reserved, paidPaise: Number(row.paid), lifetimePaise: Number(row.lifetime) };
}

const IST = 330 * 60_000;
export function istStartOfDay(d = new Date()) {
  const t = new Date(d.getTime() + IST);
  t.setUTCHours(0, 0, 0, 0);
  return new Date(t.getTime() - IST);
}
export function istStartOfWeek(d = new Date()) {
  const s = istStartOfDay(d);
  const dow = new Date(s.getTime() + IST).getUTCDay();
  return new Date(s.getTime() - ((dow + 6) % 7) * 86400_000);
}
export function istStartOfMonth(d = new Date()) {
  const t = new Date(d.getTime() + IST);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1) - IST);
}

async function periodTotals(riderId: string, from: Date) {
  const r = await db.execute(sql`SELECT kind, COALESCE(sum(amount_paise),0)::text AS total FROM rider_earnings_ledger
    WHERE rider_id = ${riderId}::uuid AND kind <> 'PAYOUT' AND created_at >= ${from.toISOString()}::timestamptz GROUP BY kind`);
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const row of r.rows as { kind: string; total: string }[]) {
    byKind[row.kind] = Number(row.total);
    total += Number(row.total);
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks).where(and(eq(deliveryTasks.riderId, riderId), eq(deliveryTasks.status, "DELIVERED"), sql`${deliveryTasks.deliveredAt} >= ${from.toISOString()}::timestamptz`));
  return { totalPaise: total, deliveries: n, byKind };
}

export async function earningsOverview(riderId: string) {
  const [today, week, month, bal] = await Promise.all([
    periodTotals(riderId, istStartOfDay()), periodTotals(riderId, istStartOfWeek()), periodTotals(riderId, istStartOfMonth()), balances(riderId),
  ]);
  return { today, week, month, balances: bal };
}

export async function listLedger(riderId: string, limit: number, offset: number) {
  const rows = await db
    .select({ e: riderLedger, orderRef: deliveryTasks.orderRef })
    .from(riderLedger)
    .leftJoin(deliveryTasks, eq(deliveryTasks.id, riderLedger.taskId))
    .where(eq(riderLedger.riderId, riderId))
    .orderBy(desc(riderLedger.id)).limit(limit).offset(offset);
  return rows.map(({ e, orderRef }) => ({ id: e.id, kind: e.kind, amountPaise: e.amountPaise, description: e.description, orderRef, availableAt: e.availableAt, createdAt: e.createdAt, pending: e.availableAt > new Date() && e.kind !== "PAYOUT" }));
}

export async function listPayouts(riderId: string) {
  const rows = await db.select().from(riderPayouts).where(eq(riderPayouts.riderId, riderId)).orderBy(desc(riderPayouts.createdAt)).limit(50);
  return rows.map((p) => ({ id: p.id, amountPaise: p.amountPaise, status: p.status, payoutRef: p.status === "PAID" ? p.payoutRef : null, failureReason: p.failureReason, createdAt: p.createdAt, paidAt: p.paidAt }));
}

async function cashTotals(riderId: string, d: DbLike = db) {
  const result = await d.execute(sql`SELECT
    COALESCE((SELECT sum(cod_collected_paise) FROM delivery_tasks
      WHERE rider_id = ${riderId}::uuid AND status = 'DELIVERED' AND payment_mode = 'COD' AND cod_collected_paise > 0),0)::text AS collected,
    COALESCE((SELECT sum(amount_paise) FROM rider_cash_handovers WHERE rider_id = ${riderId}::uuid),0)::text AS handed_over,
    (SELECT count(*)::int FROM delivery_tasks
      WHERE rider_id = ${riderId}::uuid AND status = 'DELIVERED' AND payment_mode = 'COD' AND cod_collected_paise > 0) AS deliveries`);
  const row = result.rows[0] as { collected: string; handed_over: string; deliveries: number };
  const collectedPaise = Number(row.collected);
  const handedOverPaise = Number(row.handed_over);
  return { collectedPaise, handedOverPaise, duePaise: collectedPaise - handedOverPaise, codDeliveries: row.deliveries };
}

export async function riderCashStatus(riderId: string) {
  return cashTotals(riderId);
}

export async function adminCashSummary() {
  const [totals, ridersDue, recentHandovers] = await Promise.all([
    db.execute(sql`SELECT
      COALESCE((SELECT sum(cod_collected_paise) FROM delivery_tasks
        WHERE status = 'DELIVERED' AND payment_mode = 'COD' AND cod_collected_paise > 0),0)::text AS collected,
      COALESCE((SELECT sum(amount_paise) FROM rider_cash_handovers),0)::text AS handed_over`),
    db.execute(sql`WITH collected AS (
        SELECT rider_id, sum(cod_collected_paise)::bigint AS amount, count(*)::int AS deliveries
        FROM delivery_tasks
        WHERE status = 'DELIVERED' AND payment_mode = 'COD' AND cod_collected_paise > 0
        GROUP BY rider_id
      ), handed AS (
        SELECT rider_id, sum(amount_paise)::bigint AS amount
        FROM rider_cash_handovers GROUP BY rider_id
      )
      SELECT r.id AS rider_id, r.full_name,
        COALESCE(c.amount,0)::text AS collected,
        COALESCE(h.amount,0)::text AS handed_over,
        (COALESCE(c.amount,0) - COALESCE(h.amount,0))::text AS due,
        COALESCE(c.deliveries,0)::int AS deliveries
      FROM delivery_riders r
      LEFT JOIN collected c ON c.rider_id = r.id
      LEFT JOIN handed h ON h.rider_id = r.id
      WHERE COALESCE(c.amount,0) > COALESCE(h.amount,0)
      ORDER BY COALESCE(c.amount,0) - COALESCE(h.amount,0) DESC, r.full_name
      LIMIT 200`),
    db.select({
      id: riderCashHandovers.id,
      riderId: riderCashHandovers.riderId,
      riderName: riders.fullName,
      amountPaise: riderCashHandovers.amountPaise,
      reference: riderCashHandovers.reference,
      receivedBy: adminUsers.name,
      createdAt: riderCashHandovers.createdAt,
    }).from(riderCashHandovers)
      .innerJoin(riders, eq(riders.id, riderCashHandovers.riderId))
      .innerJoin(adminUsers, eq(adminUsers.id, riderCashHandovers.receivedBy))
      .orderBy(desc(riderCashHandovers.createdAt)).limit(50),
  ]);
  const total = totals.rows[0] as { collected: string; handed_over: string };
  const collectedPaise = Number(total.collected);
  const handedOverPaise = Number(total.handed_over);
  return {
    totals: { collectedPaise, handedOverPaise, duePaise: collectedPaise - handedOverPaise },
    riders: (ridersDue.rows as { rider_id: string; full_name: string | null; collected: string; handed_over: string; due: string; deliveries: number }[]).map((r) => ({
      riderId: r.rider_id,
      riderName: r.full_name,
      collectedPaise: Number(r.collected),
      handedOverPaise: Number(r.handed_over),
      duePaise: Number(r.due),
      codDeliveries: r.deliveries,
    })),
    recentHandovers,
  };
}

export async function reconcileCashHandover(admin: Admin, riderId: string, amountPaise: number, reference: string) {
  const ref = reference?.trim();
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw E.unprocessable("INVALID_AMOUNT", "Cash handover must be a positive whole number of paise");
  if (!ref || ref.length < 3 || ref.length > 100) throw E.unprocessable("REFERENCE_REQUIRED", "Enter a cash receipt reference (3–100 characters)");
  return db.transaction(async (tx) => {
    const [rider] = await tx.select({ id: riders.id }).from(riders).where(eq(riders.id, riderId)).for("update");
    if (!rider) throw E.notFound("Rider not found");
    const [existing] = await tx.select().from(riderCashHandovers).where(and(eq(riderCashHandovers.riderId, riderId), eq(riderCashHandovers.reference, ref))).limit(1);
    if (existing) {
      if (existing.amountPaise !== amountPaise) throw E.conflict("REFERENCE_REUSED", "This receipt reference was already used for a different amount");
      return { id: existing.id, amountPaise: existing.amountPaise, reference: existing.reference, replayed: true };
    }
    const balance = await cashTotals(riderId, tx);
    if (amountPaise > balance.duePaise) {
      throw E.conflict("CASH_AMOUNT_EXCEEDS_DUE", "Handover amount exceeds the rider's unreconciled COD cash", { duePaise: balance.duePaise });
    }
    const [handover] = await tx.insert(riderCashHandovers).values({
      riderId, amountPaise, reference: ref, receivedBy: admin.adminId,
    }).returning();
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "cash.handover_reconciled", entityType: "cash_handover", entityId: String(handover.id), payload: { riderId, amountPaise, reference: ref } });
    await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "CASH_HANDOVER", title: "Cash handover recorded", body: `₹${(amountPaise / 100).toFixed(2)} received · Ref ${ref}` });
    return { id: handover.id, amountPaise, reference: ref, replayed: false, duePaise: balance.duePaise - amountPaise };
  });
}

/* ───────────────────────── Payouts ───────────────────────── */
function bankSnapshot(r: typeof riders.$inferSelect) {
  return { holder: r.bankHolder, last4: r.bankAccountLast4, ifsc: r.bankIfsc, hasUpi: !!r.upiIdEnc };
}

export async function requestPayout(riderId: string, idempotencyKey?: string) {
  const cfg = await getDispatchConfig();
  if (idempotencyKey) {
    const [ex] = await db.select().from(riderPayouts).where(eq(riderPayouts.idempotencyKey, `${riderId}:${idempotencyKey}`)).limit(1);
    if (ex) return { id: ex.id, amountPaise: ex.amountPaise, status: ex.status };
  }
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(riders).where(eq(riders.id, riderId)).for("update");
    if (!r.bankAccountEnc) throw E.unprocessable("BANK_REQUIRED", "Add bank details before requesting a payout");
    const [open] = await tx.select().from(riderPayouts).where(and(eq(riderPayouts.riderId, riderId), sql`${riderPayouts.status} in ('REQUESTED','APPROVED','PROCESSING')`)).limit(1);
    if (open) throw E.conflict("PAYOUT_OPEN", "You already have a payout in progress");
    const bal = await balances(riderId);
    if (bal.payablePaise < cfg.minPayoutPaise) throw E.unprocessable("BELOW_MINIMUM", `Minimum payout is ₹${(cfg.minPayoutPaise / 100).toFixed(2)}`, { payablePaise: bal.payablePaise });
    const [p] = await tx.insert(riderPayouts).values({ riderId, amountPaise: bal.payablePaise, requestedBy: "RIDER", bankSnapshot: bankSnapshot(r), idempotencyKey: idempotencyKey ? `${riderId}:${idempotencyKey}` : null }).returning();
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "payout.requested", entityType: "payout", entityId: p.id, payload: { amountPaise: p.amountPaise } });
    return { id: p.id, amountPaise: p.amountPaise, status: p.status };
  });
}

type Admin = { adminId: string; role: AdminRole };

function assertCheckerNotMaker(makerId: string | null, admin: Admin) {
  if (makerId && makerId === admin.adminId && admin.role !== "SUPER_ADMIN") throw E.forbidden("A different administrator must approve this (maker–checker)", "SELF_APPROVAL");
}

export async function approvePayout(admin: Admin, id: string) {
  const res = await db.update(riderPayouts).set({ status: "APPROVED", approvedBy: admin.adminId, approvedAt: new Date() }).where(and(eq(riderPayouts.id, id), eq(riderPayouts.status, "REQUESTED"))).returning();
  if (!res.length) throw E.conflict("INVALID_STATE", "Payout is not awaiting approval");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: "payout.approved", entityType: "payout", entityId: id });
}

async function maybeCompleteBatch(tx: Tx, batchId: string | null) {
  if (!batchId) return;
  const [{ open }] = await tx.select({ open: sql<number>`count(*)::int` }).from(riderPayouts).where(and(eq(riderPayouts.batchId, batchId), sql`${riderPayouts.status} in ('REQUESTED','APPROVED','PROCESSING')`));
  if (open === 0) await tx.update(payoutBatches).set({ status: "COMPLETED" }).where(eq(payoutBatches.id, batchId));
}

/** Only an admin entering a real bank/provider reference can mark a payout PAID. This writes the PAYOUT ledger entry. */
export async function markPayoutPaid(admin: Admin, id: string, payoutRef: string) {
  if (!payoutRef || payoutRef.trim().length < 6) throw E.unprocessable("REFERENCE_REQUIRED", "Enter the bank transfer reference (UTR) to confirm payment");
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(riderPayouts).where(eq(riderPayouts.id, id)).for("update");
    if (!p) throw E.notFound("Payout not found");
    const providerConfirmed = p.status === "PROCESSING" && p.providerStatus === "SUCCEEDED" && p.providerReference === payoutRef.trim();
    if (p.status !== "APPROVED" && !providerConfirmed) throw E.conflict("INVALID_STATE", "Only approved manual payouts or provider-confirmed payouts can be marked paid");
    const bal = await balances(p.riderId);
    if (bal.payablePaise + bal.reservedPaise < p.amountPaise) throw E.conflict("INSUFFICIENT_BALANCE", "Rider balance is lower than payout amount; investigate before paying");
    const [le] = await tx.insert(riderLedger).values({
      riderId: p.riderId, kind: "PAYOUT", amountPaise: -p.amountPaise, availableAt: new Date(), idempotencyKey: `payout:${p.id}`,
      description: `Payout ${payoutRef.trim()}`, refType: "payout", refId: p.id, createdBy: admin.adminId,
    }).onConflictDoNothing({ target: riderLedger.idempotencyKey }).returning();
    await tx.update(riderPayouts).set({ status: "PAID", payoutRef: payoutRef.trim(), paidBy: admin.adminId, paidAt: new Date() }).where(eq(riderPayouts.id, id));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "payout.paid", entityType: "payout", entityId: id, payload: { amountPaise: p.amountPaise, payoutRef: payoutRef.trim(), ledgerEntryId: le?.id } });
    await notify(tx, { recipientType: "RIDER", recipientId: p.riderId, kind: "PAYOUT_UPDATE", title: "Payout sent", body: `₹${(p.amountPaise / 100).toFixed(2)} was transferred. Ref ${payoutRef.trim()}` });
    await maybeCompleteBatch(tx, p.batchId);
  });
}

export async function markPayoutFailed(admin: Admin, id: string, reason: string) {
  if (!reason?.trim()) throw E.unprocessable("REASON_REQUIRED", "Failure reason required");
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(riderPayouts).where(eq(riderPayouts.id, id)).for("update");
    if (!p) throw E.notFound("Payout not found");
    if (!["REQUESTED", "APPROVED"].includes(p.status)) throw E.conflict("INVALID_STATE", "Payout already finalised");
    await tx.update(riderPayouts).set({ status: "FAILED", failureReason: reason }).where(eq(riderPayouts.id, id));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "payout.failed", entityType: "payout", entityId: id, payload: { reason } });
    await notify(tx, { recipientType: "RIDER", recipientId: p.riderId, kind: "PAYOUT_UPDATE", title: "Payout failed", body: "Your payout could not be completed. The amount is back in your balance." });
    await maybeCompleteBatch(tx, p.batchId);
  });
}

export async function processPayoutWithProvider(admin: Admin, id: string) {
  if (!payoutProviderConfigured()) throw E.unavailable("PAYOUT_PROVIDER_NOT_CONFIGURED", "Configure the payout provider URL and token, or use the manual bank-transfer workflow");
  const prepared = await db.transaction(async (tx) => {
    const [p] = await tx.select().from(riderPayouts).where(eq(riderPayouts.id, id)).for("update");
    if (!p) throw E.notFound("Payout not found");
    if (p.status !== "APPROVED" && p.status !== "PROCESSING") throw E.conflict("INVALID_STATE", "Only approved or processing payouts can be sent or checked");
    const [r] = await tx.select().from(riders).where(eq(riders.id, p.riderId));
    if (!r?.bankAccountEnc || !r.bankHolder || !r.bankIfsc) throw E.unprocessable("BANK_REQUIRED", "Complete rider bank details before sending this payout");
    const alreadySucceeded = p.status === "PROCESSING" && p.providerStatus === "SUCCEEDED" && !!p.providerReference;
    const checkStatus = p.status === "PROCESSING" && p.providerStatus === "PROCESSING";
    if (p.status === "APPROVED") {
      await tx.update(riderPayouts).set({ status: "PROCESSING", providerStatus: "SUBMITTING", providerAttemptedAt: new Date() }).where(eq(riderPayouts.id, id));
    }
    return { payout: p, rider: r, checkStatus, alreadySucceeded };
  });

  if (prepared.alreadySucceeded) {
    await markPayoutPaid(admin, id, prepared.payout.providerReference!);
    return { id, status: "PAID", providerStatus: "SUCCEEDED", providerReference: prepared.payout.providerReference };
  }

  let accountNumber: string;
  try { accountNumber = decrypt(prepared.rider.bankAccountEnc!); } catch {
    throw E.unavailable("PAYOUT_BANK_DATA_INVALID", "Stored bank details could not be decrypted; verify the rider's bank details before retrying");
  }
  const result = await submitOrCheckProviderPayout({
    payoutId: id,
    amountPaise: prepared.payout.amountPaise,
    accountHolder: prepared.rider.bankHolder!,
    accountNumber,
    ifsc: prepared.rider.bankIfsc!,
    checkStatus: prepared.checkStatus,
  });

  if (result.status === "SUCCEEDED") {
    if (!result.reference || result.reference.trim().length < 6) {
      throw E.unavailable("PAYOUT_PROVIDER_REFERENCE_MISSING", "Provider reported success without a valid transfer reference; verify status with the provider before retrying");
    }
    await db.update(riderPayouts).set({ providerStatus: "SUCCEEDED", providerReference: result.reference }).where(and(eq(riderPayouts.id, id), eq(riderPayouts.status, "PROCESSING")));
    await markPayoutPaid(admin, id, result.reference);
  } else if (result.status === "FAILED") {
    const reason = "Payout provider reported a failed transfer";
    await db.transaction(async (tx) => {
      const [p] = await tx.select().from(riderPayouts).where(eq(riderPayouts.id, id)).for("update");
      if (!p) throw E.notFound("Payout not found");
      if (p.status !== "PROCESSING") throw E.conflict("INVALID_STATE", "Payout state changed while checking the provider");
      await tx.update(riderPayouts).set({ status: "FAILED", providerStatus: "FAILED", failureReason: reason }).where(eq(riderPayouts.id, id));
      await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "payout.provider_failed", entityType: "payout", entityId: id, payload: { reason } });
      await notify(tx, { recipientType: "RIDER", recipientId: p.riderId, kind: "PAYOUT_UPDATE", title: "Payout failed", body: "Your payout could not be completed. The amount is back in your balance." });
      await maybeCompleteBatch(tx, p.batchId);
    });
  } else {
    await db.update(riderPayouts).set({ providerStatus: "PROCESSING", providerReference: result.reference ?? prepared.payout.providerReference, providerAttemptedAt: new Date() }).where(and(eq(riderPayouts.id, id), eq(riderPayouts.status, "PROCESSING")));
  }

  const [updated] = await db.select().from(riderPayouts).where(eq(riderPayouts.id, id));
  return { id, status: updated.status, providerStatus: updated.providerStatus, providerReference: updated.providerReference };
}

export async function reconcilePayout(admin: Admin, id: string, statementRef: string) {
  if (!statementRef?.trim()) throw E.unprocessable("REFERENCE_REQUIRED", "Bank statement reference required");
  const res = await db.update(riderPayouts).set({ reconciledAt: new Date(), reconciledBy: admin.adminId }).where(and(eq(riderPayouts.id, id), eq(riderPayouts.status, "PAID"), sql`${riderPayouts.reconciledAt} is null`)).returning();
  if (!res.length) throw E.conflict("INVALID_STATE", "Only unreconciled paid payouts can be reconciled");
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: "payout.reconciled", entityType: "payout", entityId: id, payload: { statementRef } });
}

export async function createBatch(admin: Admin, note?: string) {
  const cfg = await getDispatchConfig();
  return db.transaction(async (tx) => {
    const rs = await tx.select().from(riders).where(and(eq(riders.onboardingStatus, "APPROVED"), sql`${riders.bankAccountEnc} is not null`));
    const [batch] = await tx.insert(payoutBatches).values({ createdBy: admin.adminId, note: note ?? null }).returning();
    let total = 0;
    let count = 0;
    for (const r of rs) {
      const [open] = await tx.select().from(riderPayouts).where(and(eq(riderPayouts.riderId, r.id), sql`${riderPayouts.status} in ('REQUESTED','APPROVED','PROCESSING')`)).limit(1);
      if (open) continue;
      const bal = await balances(r.id);
      if (bal.payablePaise < cfg.minPayoutPaise) continue;
      await tx.insert(riderPayouts).values({ riderId: r.id, batchId: batch.id, amountPaise: bal.payablePaise, requestedBy: "ADMIN_BATCH", bankSnapshot: bankSnapshot(r) });
      total += bal.payablePaise;
      count++;
    }
    if (count === 0) throw E.unprocessable("NOTHING_TO_PAY", "No riders have a payable balance above the minimum");
    await tx.update(payoutBatches).set({ totalPaise: total }).where(eq(payoutBatches.id, batch.id));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "batch.created", entityType: "payout_batch", entityId: batch.id, payload: { count, total } });
    return { id: batch.id, count, totalPaise: total };
  });
}

export async function approveBatch(admin: Admin, id: string) {
  await db.transaction(async (tx) => {
    const [b] = await tx.select().from(payoutBatches).where(eq(payoutBatches.id, id)).for("update");
    if (!b) throw E.notFound("Batch not found");
    if (b.status !== "DRAFT") throw E.conflict("INVALID_STATE", "Batch is not a draft");
    assertCheckerNotMaker(b.createdBy, admin);
    await tx.update(payoutBatches).set({ status: "APPROVED", approvedBy: admin.adminId, approvedAt: new Date() }).where(eq(payoutBatches.id, id));
    await tx.update(riderPayouts).set({ status: "APPROVED", approvedBy: admin.adminId, approvedAt: new Date() }).where(and(eq(riderPayouts.batchId, id), eq(riderPayouts.status, "REQUESTED")));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: "batch.approved", entityType: "payout_batch", entityId: id, payload: { selfApproved: b.createdBy === admin.adminId } });
  });
}

/* ───────────────────────── Adjustments (maker–checker) ───────────────────────── */
export async function createAdjustment(admin: Admin, i: { riderId: string; amountPaise: number; reason: string; kind: "ADJUSTMENT" | "BONUS" | "REVERSAL"; taskId?: string }) {
  if (!Number.isInteger(i.amountPaise) || i.amountPaise === 0 || Math.abs(i.amountPaise) > 5_000_000) throw E.unprocessable("INVALID_AMOUNT", "Amount must be a non-zero whole number of paise (max ₹50,000)");
  if (!i.reason?.trim() || i.reason.length < 5) throw E.unprocessable("REASON_REQUIRED", "A descriptive reason is required");
  const [r] = await db.select({ id: riders.id }).from(riders).where(eq(riders.id, i.riderId));
  if (!r) throw E.notFound("Rider not found");
  const [a] = await db.insert(ledgerAdjustments).values({ riderId: i.riderId, taskId: i.taskId ?? null, kind: i.kind, amountPaise: i.amountPaise, reason: i.reason, createdBy: admin.adminId }).returning();
  await audit(db, { actorType: "ADMIN", actorId: admin.adminId, action: "adjustment.created", entityType: "adjustment", entityId: a.id, payload: { amountPaise: i.amountPaise, riderId: i.riderId } });
  return a;
}

export async function decideAdjustment(admin: Admin, id: string, approve: boolean) {
  await db.transaction(async (tx) => {
    const [a] = await tx.select().from(ledgerAdjustments).where(eq(ledgerAdjustments.id, id)).for("update");
    if (!a) throw E.notFound("Adjustment not found");
    if (a.status !== "PENDING") throw E.conflict("INVALID_STATE", "Adjustment already decided");
    assertCheckerNotMaker(a.createdBy, admin);
    let entryId: number | null = null;
    if (approve) {
      const [le] = await tx.insert(riderLedger).values({
        riderId: a.riderId, taskId: a.taskId, kind: a.kind === "BONUS" ? "BONUS" : a.kind === "REVERSAL" ? "REVERSAL" : "ADJUSTMENT",
        amountPaise: a.amountPaise, availableAt: new Date(), idempotencyKey: `adjustment:${a.id}`, description: a.reason,
        refType: "adjustment", refId: a.id, createdBy: admin.adminId,
      }).onConflictDoNothing({ target: riderLedger.idempotencyKey }).returning();
      entryId = le?.id ?? null;
      await notify(tx, { recipientType: "RIDER", recipientId: a.riderId, kind: "EARNINGS_CREDITED", title: a.amountPaise > 0 ? "Bonus / adjustment credited" : "Earnings adjustment", body: a.reason });
    }
    await tx.update(ledgerAdjustments).set({ status: approve ? "APPROVED" : "REJECTED", decidedBy: admin.adminId, decidedAt: new Date(), ledgerEntryId: entryId }).where(eq(ledgerAdjustments.id, id));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: approve ? "adjustment.approved" : "adjustment.rejected", entityType: "adjustment", entityId: id, payload: { selfApproved: a.createdBy === admin.adminId } });
  });
}

/* ───────────────────────── Admin finance views ───────────────────────── */
export async function financeSummary() {
  const r = await db.execute(sql`SELECT
    COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'PAYOUT'),0)::text AS earned,
    COALESCE(-sum(amount_paise) FILTER (WHERE kind = 'PAYOUT'),0)::text AS paid,
    COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'PAYOUT' AND available_at > now()),0)::text AS pending,
    COALESCE(sum(amount_paise),0)::text AS outstanding FROM rider_earnings_ledger`);
  const p = await db.execute(sql`SELECT status, count(*)::int AS n, COALESCE(sum(amount_paise),0)::text AS total FROM rider_payouts GROUP BY status`);
  const unrec = await db.execute(sql`SELECT count(*)::int AS n FROM rider_payouts WHERE status='PAID' AND reconciled_at IS NULL`);
  // Reconciliation invariants
  const inv = await db.execute(sql`SELECT
    (SELECT COALESCE(-sum(amount_paise),0)::text FROM rider_earnings_ledger WHERE kind='PAYOUT') AS ledger_paid,
    (SELECT COALESCE(sum(amount_paise),0)::text FROM rider_payouts WHERE status='PAID') AS payouts_paid,
    (SELECT count(*)::int FROM (SELECT rider_id FROM rider_earnings_ledger GROUP BY rider_id HAVING sum(amount_paise) < 0) x) AS negative_riders`);
  const daily = await db.execute(sql`SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS day,
    COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'PAYOUT'),0)::text AS earned, COALESCE(-sum(amount_paise) FILTER (WHERE kind='PAYOUT'),0)::text AS paid
    FROM rider_earnings_ledger WHERE created_at > now() - interval '14 days' GROUP BY 1 ORDER BY 1`);
  const row = r.rows[0] as Record<string, string>;
  const i = inv.rows[0] as Record<string, string | number>;
  return {
    totals: { earnedPaise: Number(row.earned), paidPaise: Number(row.paid), pendingPaise: Number(row.pending), outstandingPaise: Number(row.outstanding) },
    payoutProviderConfigured: payoutProviderConfigured(),
    payoutsByStatus: (p.rows as { status: string; n: number; total: string }[]).map((x) => ({ status: x.status, count: x.n, totalPaise: Number(x.total) })),
    unreconciledPaid: (unrec.rows[0] as { n: number }).n,
    reconciliation: { ledgerPaidPaise: Number(i.ledger_paid), payoutsPaidPaise: Number(i.payouts_paid), balanced: String(i.ledger_paid) === String(i.payouts_paid), ridersWithNegativeBalance: Number(i.negative_riders) },
    daily: (daily.rows as { day: string; earned: string; paid: string }[]).map((d) => ({ day: d.day, earnedPaise: Number(d.earned), paidPaise: Number(d.paid) })),
  };
}

export async function adminListPayouts(status: string | undefined, limit: number, offset: number) {
  const rows = await db
    .select({ p: riderPayouts, name: riders.fullName })
    .from(riderPayouts).innerJoin(riders, eq(riders.id, riderPayouts.riderId))
    .where(status ? eq(riderPayouts.status, status) : undefined)
    .orderBy(desc(riderPayouts.createdAt)).limit(limit).offset(offset);
  return rows.map(({ p, name }) => ({ ...p, riderName: name, bankSnapshot: p.bankSnapshot }));
}

export async function adminListLedger(riderId: string | undefined, limit: number, offset: number) {
  const rows = await db
    .select({ e: riderLedger, name: riders.fullName, orderRef: deliveryTasks.orderRef })
    .from(riderLedger).innerJoin(riders, eq(riders.id, riderLedger.riderId)).leftJoin(deliveryTasks, eq(deliveryTasks.id, riderLedger.taskId))
    .where(riderId ? eq(riderLedger.riderId, riderId) : undefined)
    .orderBy(desc(riderLedger.id)).limit(limit).offset(offset);
  return rows.map(({ e, name, orderRef }) => ({ id: e.id, riderId: e.riderId, riderName: name, kind: e.kind, amountPaise: e.amountPaise, description: e.description, orderRef, createdBy: e.createdBy, createdAt: e.createdAt }));
}

export async function adminListAdjustments() {
  const rows = await db
    .select({ a: ledgerAdjustments, name: riders.fullName, maker: adminUsers.name })
    .from(ledgerAdjustments).innerJoin(riders, eq(riders.id, ledgerAdjustments.riderId)).innerJoin(adminUsers, eq(adminUsers.id, ledgerAdjustments.createdBy))
    .orderBy(desc(ledgerAdjustments.createdAt)).limit(100);
  return rows.map(({ a, name, maker }) => ({ ...a, riderName: name, makerName: maker }));
}

export async function adminListBatches() {
  return db.select().from(payoutBatches).orderBy(desc(payoutBatches.createdAt)).limit(50);
}
