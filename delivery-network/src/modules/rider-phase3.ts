import { and, desc, eq, gt, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deliveryTasks, riderCurrentLocation, riderIncentiveCampaigns, riderLedger, riders,
  riderReferrals, riderReferralCodes, riderSosAlerts, riderVehicleChangeRequests, riderDocuments,
} from "@/db/schema";
import { VEHICLE_DOCUMENTS, VEHICLE_TYPES } from "@/lib/constants";
import { E } from "@/lib/http";
import { randomToken, sha256 } from "@/lib/crypto";
import { audit, notify, type Tx } from "./core";
import { getDispatchConfig, getJsonConfig } from "./config";

type ReferralConfig = { referralRewardPaise: number; referralDeliveriesToQualify: number };
const NO_REFERRAL_REWARD: ReferralConfig = { referralRewardPaise: 0, referralDeliveriesToQualify: 3 };

export async function riderPerformance(riderId: string) {
  const deliveryResult = await db.execute(sql`SELECT
    count(*) FILTER (WHERE status='DELIVERED')::int AS delivered,
    count(*) FILTER (WHERE status IN ('FAILED','CANCELLED'))::int AS unsuccessful,
    COALESCE(avg(extract(epoch FROM delivered_at - accepted_at)/60) FILTER (WHERE status='DELIVERED' AND delivered_at IS NOT NULL AND accepted_at IS NOT NULL),0)::float AS average_minutes,
    COALESCE(avg((delivered_at <= created_at + (${(await getDispatchConfig()).slaMinutes}::int * interval '1 minute'))::int) FILTER (WHERE status='DELIVERED'),0)::float AS on_time
    FROM delivery_tasks WHERE rider_id=${riderId}::uuid AND created_at >= now() - interval '30 days'`);
  const offersResult = await db.execute(sql`SELECT
    count(*) FILTER (WHERE status IN ('ACCEPTED','COMPLETED'))::int AS accepted,
    count(*) FILTER (WHERE status IN ('REJECTED','EXPIRED'))::int AS declined,
    count(*) FILTER (WHERE status IN ('ACCEPTED','COMPLETED','REJECTED','EXPIRED'))::int AS answered
    FROM delivery_assignments WHERE rider_id=${riderId}::uuid AND offered_at >= now() - interval '30 days'`);
  const d = deliveryResult.rows[0] as { delivered: number; unsuccessful: number; average_minutes: number; on_time: number };
  const o = offersResult.rows[0] as { accepted: number; declined: number; answered: number };
  return {
    periodDays: 30,
    delivered: d.delivered,
    unsuccessful: d.unsuccessful,
    acceptanceRate: o.answered ? o.accepted / o.answered : null,
    onTimeRate: d.delivered ? d.on_time : null,
    averageDeliveryMinutes: d.delivered ? Math.round(d.average_minutes * 10) / 10 : null,
    completedOffers: o.answered,
  };
}

export async function createSosAlert(riderId: string, key: string, supplied?: { lat: number; lng: number; accuracyM?: number; recordedAt?: string }) {
  const [existing] = await db.select().from(riderSosAlerts)
    .where(and(eq(riderSosAlerts.riderId, riderId), eq(riderSosAlerts.idempotencyKey, key))).limit(1);
  if (existing) return { alert: existing, replayed: true };

  const [active] = await db.select({ id: deliveryTasks.id }).from(deliveryTasks)
    .where(and(eq(deliveryTasks.riderId, riderId), sql`${deliveryTasks.status} IN ('ASSIGNED','EN_ROUTE_PICKUP','AT_RESTAURANT','PICKED_UP','DELIVERING')`))
    .orderBy(desc(deliveryTasks.updatedAt)).limit(1);
  const [lastLocation] = supplied ? [] : await db.select().from(riderCurrentLocation)
    .where(eq(riderCurrentLocation.riderId, riderId)).limit(1);
  const recordedAt = supplied?.recordedAt ? new Date(supplied.recordedAt) : lastLocation?.recordedAt;
  const fresh = !!recordedAt && Date.now() - recordedAt.getTime() <= 10 * 60_000;
  const lat = supplied?.lat ?? (fresh ? lastLocation?.lat : undefined);
  const lng = supplied?.lng ?? (fresh ? lastLocation?.lng : undefined);
  const accuracyM = supplied?.accuracyM ?? (fresh ? lastLocation?.accuracyM : undefined);
  const taskId = active?.id ?? null;

  return db.transaction(async (tx) => {
    const [open] = await tx.select().from(riderSosAlerts)
      .where(and(eq(riderSosAlerts.riderId, riderId), sql`${riderSosAlerts.status} <> 'RESOLVED'`))
      .orderBy(desc(riderSosAlerts.createdAt)).limit(1);
    if (open) return { alert: open, replayed: true };
    const [alert] = await tx.insert(riderSosAlerts).values({
      riderId, taskId, idempotencyKey: key, lat: lat ?? null, lng: lng ?? null, accuracyM: accuracyM ?? null,
      locationRecordedAt: lat !== undefined && lng !== undefined ? recordedAt ?? null : null,
    }).onConflictDoNothing().returning();
    if (!alert) {
      const [replay] = await tx.select().from(riderSosAlerts)
        .where(and(eq(riderSosAlerts.riderId, riderId), sql`(${riderSosAlerts.idempotencyKey} = ${key} OR ${riderSosAlerts.status} <> 'RESOLVED')`))
        .orderBy(desc(riderSosAlerts.createdAt)).limit(1);
      return { alert: replay, replayed: true };
    }
    await notify(tx, {
      recipientType: "ADMIN", recipientId: "ops", kind: "ADMIN_ALERT", title: "Rider SOS alert",
      body: `Rider requested an operations check-in${taskId ? " during an active delivery" : ""}.`,
      data: { sosAlertId: alert.id, taskId },
    });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "rider.sos_created", entityType: "rider_sos_alert", entityId: alert.id, payload: { taskId, hasLocation: lat !== undefined && lng !== undefined } });
    return { alert, replayed: false };
  });
}

export async function listSosAlerts(status?: string) {
  const rows = await db.select({
    alert: riderSosAlerts, riderName: sql<string | null>`(SELECT full_name FROM delivery_riders r WHERE r.id=${riderSosAlerts.riderId})`,
    taskRef: sql<string | null>`(SELECT order_ref FROM delivery_tasks t WHERE t.id=${riderSosAlerts.taskId})`,
  }).from(riderSosAlerts)
    .where(status ? eq(riderSosAlerts.status, status) : undefined)
    .orderBy(desc(riderSosAlerts.createdAt)).limit(100);
  return rows.map(({ alert, riderName, taskRef }) => ({ ...alert, riderName, orderRef: taskRef }));
}

export async function updateSosAlert(admin: { adminId: string }, id: string, status: "ACKNOWLEDGED" | "RESOLVED", resolution?: string) {
  if (status === "RESOLVED" && !resolution?.trim()) throw E.unprocessable("RESOLUTION_REQUIRED", "Resolution notes are required");
  const now = new Date();
  await db.transaction(async (tx) => {
    const [alert] = await tx.select().from(riderSosAlerts).where(eq(riderSosAlerts.id, id)).for("update");
    if (!alert) throw E.notFound("SOS alert not found");
    if (alert.status === "RESOLVED") throw E.conflict("INVALID_STATE", "SOS alert is already resolved");
    await tx.update(riderSosAlerts).set({
      status, resolution: status === "RESOLVED" ? resolution!.trim() : alert.resolution,
      resolvedBy: status === "RESOLVED" ? admin.adminId : null, resolvedAt: status === "RESOLVED" ? now : null, updatedAt: now,
    }).where(eq(riderSosAlerts.id, id));
    await audit(tx, { actorType: "ADMIN", actorId: admin.adminId, action: `rider.sos_${status.toLowerCase()}`, entityType: "rider_sos_alert", entityId: id });
  });
}

export async function getRiderIncentives(riderId: string) {
  const [storedCode] = await db.select().from(riderReferralCodes).where(eq(riderReferralCodes.riderId, riderId)).limit(1);
  const code = storedCode?.code ?? `SV${randomToken(8).replace(/[^A-Z0-9]/gi, "").slice(0, 10).toUpperCase()}`;
  if (!storedCode) await db.insert(riderReferralCodes).values({ riderId, code }).onConflictDoNothing();
  const [savedCode] = await db.select().from(riderReferralCodes).where(eq(riderReferralCodes.riderId, riderId)).limit(1);
  const [refConfig, referrals, campaigns, delivered, earned] = await Promise.all([
    getJsonConfig<ReferralConfig>("rider_incentives", NO_REFERRAL_REWARD),
    db.select({ id: riderReferrals.id, status: riderReferrals.status, createdAt: riderReferrals.createdAt, qualifiedAt: riderReferrals.qualifiedAt })
      .from(riderReferrals).where(eq(riderReferrals.referrerId, riderId)).orderBy(desc(riderReferrals.createdAt)).limit(100),
    db.select().from(riderIncentiveCampaigns).where(and(eq(riderIncentiveCampaigns.active, true), lte(riderIncentiveCampaigns.startsAt, new Date()), gt(riderIncentiveCampaigns.endsAt, new Date()))),
    db.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks).where(and(eq(deliveryTasks.riderId, riderId), eq(deliveryTasks.status, "DELIVERED"))),
    db.select({ n: sql<number>`count(*)::int` }).from(riderLedger).where(and(eq(riderLedger.riderId, riderId), sql`(${riderLedger.idempotencyKey} LIKE 'campaign:%' OR ${riderLedger.idempotencyKey} LIKE 'referral:%')`)),
  ]);
  const campaignItems = await Promise.all(campaigns.map(async (c) => {
    const [progress] = await db.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks)
      .where(and(eq(deliveryTasks.riderId, riderId), eq(deliveryTasks.status, "DELIVERED"), gte(deliveryTasks.deliveredAt, c.startsAt), lte(deliveryTasks.deliveredAt, c.endsAt)));
    const [reward] = await db.select({ id: riderLedger.id }).from(riderLedger)
      .where(eq(riderLedger.idempotencyKey, `campaign:${c.id}:${riderId}`)).limit(1);
    return { id: c.id, name: c.name, description: c.description, target: c.deliveryTarget, delivered: progress.n, rewardPaise: c.rewardPaise, completed: !!reward, startsAt: c.startsAt, endsAt: c.endsAt };
  }));
  return {
    referralCode: savedCode?.code ?? code,
    referralRewardEnabled: refConfig.referralRewardPaise > 0,
    referralRewardPaise: refConfig.referralRewardPaise,
    referralDeliveriesToQualify: refConfig.referralDeliveriesToQualify,
    referrals,
    completedDeliveries: delivered[0].n,
    rewardsEarned: earned[0].n,
    campaigns: campaignItems,
    note: "Rewards are internal ledger credits only. Payout remains subject to Savour review; no external transfer is implied.",
  };
}

export async function listIncentiveCampaigns() {
  return db.select().from(riderIncentiveCampaigns).orderBy(desc(riderIncentiveCampaigns.createdAt)).limit(100);
}

export async function saveIncentiveCampaign(adminId: string, id: string | null, v: {
  name: string; description: string; deliveryTarget: number; rewardPaise: number; startsAt: string; endsAt: string; active: boolean;
}, idempotencyKey?: string) {
  const startsAt = new Date(v.startsAt); const endsAt = new Date(v.endsAt);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) throw E.badRequest("Invalid campaign date range");
  if (id) {
    const [row] = await db.update(riderIncentiveCampaigns).set({ ...v, startsAt, endsAt, updatedAt: new Date() })
      .where(eq(riderIncentiveCampaigns.id, id)).returning();
    if (!row) throw E.notFound("Campaign not found");
    await audit(db, { actorType: "ADMIN", actorId: adminId, action: "incentive.campaign_updated", entityType: "incentive_campaign", entityId: id });
    return row;
  }
  const requestHash = idempotencyKey ? sha256(JSON.stringify(v)) : null;
  if (idempotencyKey) {
    const [existing] = await db.select().from(riderIncentiveCampaigns).where(eq(riderIncentiveCampaigns.idempotencyKey, idempotencyKey)).limit(1);
    if (existing) {
      if (existing.requestHash !== requestHash) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with a different campaign");
      return { ...existing, replayed: true };
    }
  }
  const [row] = await db.insert(riderIncentiveCampaigns).values({
    ...v, startsAt, endsAt, createdBy: adminId, idempotencyKey: idempotencyKey ?? null, requestHash,
  }).onConflictDoNothing().returning();
  if (!row) {
    const [existing] = idempotencyKey ? await db.select().from(riderIncentiveCampaigns).where(eq(riderIncentiveCampaigns.idempotencyKey, idempotencyKey)).limit(1) : [];
    if (existing && existing.requestHash === requestHash) return { ...existing, replayed: true };
    if (existing) throw E.conflict("IDEMPOTENCY_KEY_REUSED", "Request key was already used with a different campaign");
    throw E.conflict("CAMPAIGN_CREATE_CONFLICT", "Campaign could not be created");
  }
  await audit(db, { actorType: "ADMIN", actorId: adminId, action: "incentive.campaign_created", entityType: "incentive_campaign", entityId: row.id });
  return { ...row, replayed: false };
}

export async function creditConfiguredIncentives(tx: Tx, riderId: string, at: Date) {
  const campaigns = await tx.select().from(riderIncentiveCampaigns)
    .where(and(eq(riderIncentiveCampaigns.active, true), lte(riderIncentiveCampaigns.startsAt, at), gt(riderIncentiveCampaigns.endsAt, at)));
  const cfg = await getDispatchConfig();
  for (const campaign of campaigns) {
    const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks)
      .where(and(eq(deliveryTasks.riderId, riderId), eq(deliveryTasks.status, "DELIVERED"), gte(deliveryTasks.deliveredAt, campaign.startsAt), lte(deliveryTasks.deliveredAt, campaign.endsAt)));
    if (count.n < campaign.deliveryTarget) continue;
    await tx.insert(riderLedger).values({
      riderId, taskId: null, kind: "INCENTIVE_CAMPAIGN", amountPaise: campaign.rewardPaise,
      availableAt: new Date(Date.now() + cfg.earningsHoldHours * 3_600_000),
      idempotencyKey: `campaign:${campaign.id}:${riderId}`, description: `Incentive campaign · ${campaign.name}`,
      breakdown: { campaignId: campaign.id, deliveryTarget: campaign.deliveryTarget }, refType: "incentive_campaign", refId: campaign.id, createdBy: "SYSTEM",
    }).onConflictDoNothing({ target: riderLedger.idempotencyKey });
  }

  const ref = await getJsonConfig<ReferralConfig>("rider_incentives", NO_REFERRAL_REWARD);
  if (ref.referralRewardPaise <= 0) return;
  const [referral] = await tx.select().from(riderReferrals).where(and(eq(riderReferrals.referredRiderId, riderId), eq(riderReferrals.status, "PENDING"))).for("update").limit(1);
  if (!referral) return;
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(deliveryTasks)
    .where(and(eq(deliveryTasks.riderId, riderId), eq(deliveryTasks.status, "DELIVERED")));
  if (count.n < ref.referralDeliveriesToQualify) return;
  const [updated] = await tx.update(riderReferrals).set({ status: "REWARDED", qualifiedAt: at })
    .where(and(eq(riderReferrals.id, referral.id), eq(riderReferrals.status, "PENDING"))).returning();
  if (!updated) return;
  const availableAt = new Date(Date.now() + cfg.earningsHoldHours * 3_600_000);
  for (const [beneficiary, suffix] of [[referral.referrerId, "referrer"], [referral.referredRiderId, "referred"]] as const) {
    await tx.insert(riderLedger).values({
      riderId: beneficiary, taskId: null, kind: "BONUS", amountPaise: ref.referralRewardPaise,
      availableAt, idempotencyKey: `referral:${referral.id}:${suffix}`,
      description: "Rider referral reward", breakdown: { referralId: referral.id },
      refType: "rider_referral", refId: referral.id, createdBy: "SYSTEM",
    }).onConflictDoNothing({ target: riderLedger.idempotencyKey });
    await notify(tx, { recipientType: "RIDER", recipientId: beneficiary, kind: "EARNINGS_CREDITED", title: "Referral reward earned", body: "A referral milestone was completed. This is an in-app ledger credit, not a confirmed bank transfer.", data: { referralId: referral.id } });
  }
}

export async function attributeReferral(tx: Tx, referredRiderId: string, rawCode?: string) {
  const code = rawCode?.trim().toUpperCase();
  if (!code) return;
  const [match] = await tx.select().from(riderReferralCodes).where(eq(riderReferralCodes.code, code)).limit(1);
  if (!match || match.riderId === referredRiderId) return;
  await tx.insert(riderReferrals).values({ referrerId: match.riderId, referredRiderId, code }).onConflictDoNothing();
}

export async function createVehicleChange(riderId: string, v: { vehicleType: string; vehicleRegistration?: string }) {
  if (!(VEHICLE_TYPES as readonly string[]).includes(v.vehicleType)) throw E.badRequest("Unsupported vehicle type");
  const registration = v.vehicleRegistration?.trim().toUpperCase() || null;
  if (v.vehicleType !== "BICYCLE" && (!registration || !/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(registration))) {
    throw E.unprocessable("VEHICLE_REGISTRATION_REQUIRED", "A valid registration is required for motor vehicles");
  }
  if (v.vehicleType === "BICYCLE" && registration) throw E.badRequest("Bicycles must not include a motor-vehicle registration");
  return db.transaction(async (tx) => {
    const [rider] = await tx.select({ onboardingStatus: riders.onboardingStatus }).from(riders).where(eq(riders.id, riderId)).for("update");
    if (!rider || rider.onboardingStatus !== "APPROVED") throw E.forbidden("Only approved riders can request a vehicle change");
    const [active] = await tx.select({ id: deliveryTasks.id }).from(deliveryTasks)
      .where(and(eq(deliveryTasks.riderId, riderId), sql`${deliveryTasks.status} IN ('ASSIGNED','EN_ROUTE_PICKUP','AT_RESTAURANT','PICKED_UP','DELIVERING')`)).limit(1);
    if (active) throw E.conflict("ACTIVE_DELIVERY", "Vehicle details cannot be changed during an active delivery");
    const [request] = await tx.select().from(riderVehicleChangeRequests).where(and(eq(riderVehicleChangeRequests.riderId, riderId), eq(riderVehicleChangeRequests.status, "PENDING"))).limit(1);
    if (request) {
      if (request.vehicleType === v.vehicleType && request.vehicleRegistration === registration) return { ...request, replayed: true };
      throw E.conflict("VEHICLE_CHANGE_PENDING", "A different vehicle change is already awaiting review");
    }
    const [created] = await tx.insert(riderVehicleChangeRequests).values({ riderId, vehicleType: v.vehicleType, vehicleRegistration: registration }).returning();
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: "rider.vehicle_change_requested", entityType: "vehicle_change", entityId: created.id, payload: { vehicleType: v.vehicleType } });
    return { ...created, replayed: false };
  });
}

export async function riderVehicleChanges(riderId: string) {
  return db.select().from(riderVehicleChangeRequests).where(eq(riderVehicleChangeRequests.riderId, riderId)).orderBy(desc(riderVehicleChangeRequests.createdAt)).limit(10);
}

export async function reviewVehicleChange(adminId: string, riderId: string, requestId: string, action: "APPROVED" | "REJECTED", reason?: string) {
  if (action === "REJECTED" && !reason?.trim()) throw E.unprocessable("REASON_REQUIRED", "A reason is required to reject a vehicle change");
  await db.transaction(async (tx) => {
    const [req] = await tx.select().from(riderVehicleChangeRequests)
      .where(and(eq(riderVehicleChangeRequests.id, requestId), eq(riderVehicleChangeRequests.riderId, riderId))).for("update");
    if (!req) throw E.notFound("Vehicle change request not found");
    if (req.status === action) return;
    if (req.status !== "PENDING") throw E.conflict("INVALID_STATE", "Vehicle change request already received a different decision");
    if (action === "APPROVED" && req.vehicleType !== "BICYCLE") {
      const documents = await tx.select().from(riderDocuments).where(and(
        eq(riderDocuments.riderId, riderId), eq(riderDocuments.status, "VERIFIED"),
        gte(riderDocuments.createdAt, req.createdAt),
      ));
      const verified = new Set(documents.map((d) => d.kind));
      const missing = VEHICLE_DOCUMENTS.filter((kind) => !verified.has(kind));
      if (missing.length) throw E.unprocessable("VEHICLE_DOCUMENTS_NOT_VERIFIED", "Upload and obtain review for current vehicle documents before approval", { missing });
    }
    const now = new Date();
    await tx.update(riderVehicleChangeRequests).set({ status: action, reason: reason ?? null, reviewedBy: adminId, reviewedAt: now, updatedAt: now }).where(eq(riderVehicleChangeRequests.id, requestId));
    if (action === "APPROVED") {
      await tx.update(riders).set({ vehicleType: req.vehicleType, vehicleRegistration: req.vehicleRegistration, updatedAt: now }).where(eq(riders.id, riderId));
    }
    await audit(tx, { actorType: "ADMIN", actorId: adminId, action: `rider.vehicle_change_${action.toLowerCase()}`, entityType: "vehicle_change", entityId: requestId, payload: { riderId, reason } });
    await notify(tx, { recipientType: "RIDER", recipientId: riderId, kind: "ACCOUNT_UPDATE", title: action === "APPROVED" ? "Vehicle details approved" : "Vehicle change needs attention", body: reason ?? (action === "APPROVED" ? "Your updated vehicle details are now active." : "Your vehicle change request was declined.") });
  });
}
