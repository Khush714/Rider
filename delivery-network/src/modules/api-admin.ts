import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveryTasks } from "@/db/schema";
import { ApiError, E, Reply, makeRouter, pageParams, parse, route } from "@/lib/http";
import { ADMIN_COOKIE, adminLogin, adminLogout, authenticateAdmin, can, permissionsFor, type AdminAuth } from "@/modules/auth";
import { dispatchConfigSchema } from "@/lib/dispatch-core";
import { setJsonConfig, getDispatchConfig, getJsonConfig, DEFAULT_EMERGENCY } from "@/modules/config";
import { audit, DEFAULT_NOTIFICATION_POLICY } from "@/modules/core";
import { getRiderAdmin, listRiders, listRiderDocuments, readDocumentFile, reviewDocument, reviewRider, type ReviewAction } from "@/modules/riders";
import { eligibleRidersForTask, manualAssign, redispatch } from "@/modules/dispatch";
import { adminCancel, adminForceComplete } from "@/modules/lifecycle";
import { createDelivery } from "@/modules/marketplace";
import {
  adminCashSummary, adminListAdjustments, adminListBatches, adminListLedger, adminListPayouts, approveBatch, approvePayout, createAdjustment, createBatch, decideAdjustment,
  financeSummary, markPayoutFailed, markPayoutPaid, processPayoutWithProvider, reconcileCashHandover, reconcilePayout, balances, riderCashStatus,
} from "@/modules/finance";
import {
  adminReply, adminTaskDetail, adminTicketDetail, adminTickets, adminListTasks, dashboard, getConfigBundle, listAudit, listIncidents, liveMap, previewCompensation,
  systemHealth, updateIncident, upsertArea, upsertRule, upsertZone,
} from "@/modules/ops";
import { adminBenefitPrograms, adminBenefitRequests, saveBenefitProgram, updateBenefitRequest } from "@/modules/benefits";
import { listIncentiveCampaigns, listSosAlerts, reviewVehicleChange, saveIncentiveCampaign, updateSosAlert } from "@/modules/rider-phase3";
import { deliveryEfficiencyAnalytics, demandForecast, riderPositioningRecommendations } from "@/modules/phase4-analytics";

type A = AdminAuth;
const region = z.object({
  centerLat: z.number().min(-90).max(90), centerLng: z.number().min(-180).max(180), radiusM: z.number().int().min(200).max(200_000),
  polygon: z.array(z.tuple([z.number(), z.number()])).min(3).nullish(),
});
const status3 = z.enum(["ACTIVE", "PAUSED", "DISABLED"]);

export const adminRoutes = [
  route<A>("POST", "auth/login", async (c) => {
    const b = parse(z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }), c.body);
    const { token, admin } = await adminLogin(b.email, b.password, c.ip);
    const secure = c.req.headers.get("x-forwarded-proto") === "https" || c.req.nextUrl.protocol === "https:";
    return new Reply({ admin, permissions: permissionsFor(admin.role) }, 200, { "Set-Cookie": `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure ? "; Secure" : ""}` });
  }, { public: true, rate: [10, 60] }),
  route<A>("POST", "auth/logout", async (c) => {
    const t = c.req.cookies.get(ADMIN_COOKIE)?.value;
    if (t) await adminLogout(t);
    return new Reply({ ok: true }, 200, { "Set-Cookie": `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
  }, { public: true }),
  route<A>("GET", "auth/me", async (c) => ({ admin: c.auth, permissions: permissionsFor(c.auth.role) })),

  route<A>("GET", "dashboard", async () => dashboard(), { perm: "deliveries.read" }),
  route<A>("GET", "map", async () => liveMap(), { perm: "map.view" }), // rider GPS only for roles holding map.view
  route<A>("GET", "analytics/delivery-efficiency", async () => deliveryEfficiencyAnalytics(), { perm: "deliveries.read" }),
  route<A>("GET", "analytics/demand-forecast", async () => demandForecast(), { perm: "deliveries.read" }),
  route<A>("GET", "analytics/rider-positioning", async () => riderPositioningRecommendations(), { perm: "deliveries.read" }),
  route<A>("GET", "system", async () => systemHealth(), { perm: "system.read" }),

  /* riders */
  route<A>("GET", "documents", async (c) => {
    const p = pageParams(c.query);
    return listRiderDocuments({ status: c.query.get("status") ?? undefined, limit: p.limit, offset: p.offset });
  }, { perm: "docs.read" }),
  route<A>("GET", "riders", async (c) => {
    const p = pageParams(c.query);
    return listRiders({ q: c.query.get("q") ?? undefined, status: c.query.get("status") ?? undefined, limit: p.limit, offset: p.offset });
  }, { perm: "riders.read" }),
  route<A>("GET", "riders/:id", async (c) => {
    const d = await getRiderAdmin(c.params.id, can(c.auth.role, "riders.review"));
    await audit(db, { actorType: "ADMIN", actorId: c.auth.adminId, action: "rider.viewed", entityType: "rider", entityId: c.params.id, ip: c.ip });
    return { ...d, balances: await balances(c.params.id), cash: await riderCashStatus(c.params.id) };
  }, { perm: "riders.read" }),
  route<A>("POST", "riders/:id/review", async (c) => {
    const b = parse(z.object({ action: z.enum(["approve", "reject", "suspend", "reactivate", "deactivate"]), reason: z.string().max(400).optional(), serviceAreaId: z.string().uuid().optional() }), c.body);
    await reviewRider(c.auth, c.params.id, b.action as ReviewAction, b, c.ip);
    return { ok: true };
  }, { perm: "riders.review" }),
  route<A>("GET", "riders/:id/documents/:docId/file", async (c) => {
    const f = await readDocumentFile(c.auth, c.params.id, c.params.docId, c.ip);
    return new Response(new Uint8Array(f.buf), { headers: { "Content-Type": f.mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
  }, { perm: "docs.read" }),
  route<A>("POST", "riders/:id/documents/:docId/review", async (c) => {
    const b = parse(z.object({ status: z.enum(["VERIFIED", "REJECTED"]), reason: z.string().max(300).optional() }), c.body);
    await reviewDocument(c.auth, c.params.id, c.params.docId, b.status, b.reason);
    return { ok: true };
  }, { perm: "riders.review" }),
  route<A>("GET", "riders/:id/ledger", async (c) => adminListLedger(c.params.id, 100, 0), { perm: "finance.read" }),
  route<A>("POST", "riders/:id/vehicle-changes/:requestId/review", async (c) => {
    const b = parse(z.object({ action: z.enum(["APPROVED", "REJECTED"]), reason: z.string().max(400).optional() }), c.body);
    await reviewVehicleChange(c.auth.adminId, c.params.id, c.params.requestId, b.action, b.reason);
    return { ok: true };
  }, { perm: "riders.review" }),

  /* deliveries */
  route<A>("GET", "deliveries", async (c) => {
    const p = pageParams(c.query);
    return adminListTasks({ status: c.query.get("status") ?? undefined, q: c.query.get("q") ?? undefined, restaurantId: c.query.get("restaurantId") ?? undefined, limit: p.limit, offset: p.offset });
  }, { perm: "deliveries.read" }),
  route<A>("GET", "deliveries/:id", async (c) => adminTaskDetail(c.params.id, can(c.auth.role, "deliveries.manage")), { perm: "deliveries.read" }),
  route<A>("GET", "deliveries/:id/eligible-riders", async (c) => eligibleRidersForTask(c.params.id), { perm: "deliveries.manage" }),
  route<A>("POST", "deliveries/:id/assign", async (c) => {
    const b = parse(z.object({ riderId: z.string().uuid(), reason: z.string().min(3).max(300) }), c.body);
    await manualAssign(c.auth, c.params.id, b.riderId, b.reason, c.ip);
    return { ok: true };
  }, { perm: "deliveries.manage" }),
  route<A>("POST", "deliveries/:id/redispatch", async (c) => redispatch(c.auth, c.params.id, c.ip), { perm: "deliveries.manage" }),
  route<A>("POST", "deliveries/:id/cancel", async (c) => {
    const b = parse(z.object({ reason: z.string().min(3).max(300), force: z.boolean().default(false) }), c.body);
    await adminCancel(c.auth, c.params.id, b.reason, b.force, c.ip);
    return { ok: true };
  }, { perm: "deliveries.manage" }),
  route<A>("POST", "deliveries/:id/force-complete", async (c) => {
    const b = parse(z.object({ reason: z.string().min(10).max(400) }), c.body);
    await adminForceComplete(c.auth, c.params.id, b.reason, c.ip);
    return { ok: true };
  }, { perm: "deliveries.manage" }),
  /** Manual intake for orders phoned in while the Marketplace feed is unavailable. Requires the real Marketplace order id; audited. */
  route<A>("POST", "deliveries/intake", async (c) => {
    const { task, replayed } = await createDelivery(c.body, "ADMIN_MANUAL", { type: "ADMIN", id: c.auth.adminId }, c.ip);
    await audit(db, { actorType: "ADMIN", actorId: c.auth.adminId, action: "delivery.manual_intake", entityType: "delivery_task", entityId: task.id, ip: c.ip });
    return new Reply({ id: task.id, status: task.status, replayed }, replayed ? 200 : 201);
  }, { perm: "deliveries.manage" }),

  route<A>("GET", "incidents", async (c) => listIncidents(c.query.get("status") ?? "OPEN"), { perm: "deliveries.read" }),
  route<A>("POST", "incidents/:id", async (c) => {
    const b = parse(z.object({ status: z.enum(["ACKNOWLEDGED", "ESCALATED", "RESOLVED"]), resolution: z.string().max(500).optional() }), c.body);
    await updateIncident(c.auth, c.params.id, b.status, b.resolution);
    return { ok: true };
  }, { perm: "incidents.manage" }),
  route<A>("GET", "safety/sos", async (c) => listSosAlerts(c.query.get("status") ?? undefined), { perm: "incidents.manage" }),
  route<A>("POST", "safety/sos/:id", async (c) => {
    const b = parse(z.object({ status: z.enum(["ACKNOWLEDGED", "RESOLVED"]), resolution: z.string().max(500).optional() }), c.body);
    await updateSosAlert(c.auth, c.params.id, b.status, b.resolution);
    return { ok: true };
  }, { perm: "incidents.manage" }),

  /* finance */
  route<A>("GET", "finance/summary", async () => financeSummary(), { perm: "finance.read" }),
  route<A>("GET", "finance/cash", async () => adminCashSummary(), { perm: "finance.read" }),
  route<A>("POST", "finance/cash/:riderId/reconcile", async (c) => {
    const b = parse(z.object({ amountPaise: z.number().int().positive().max(2_000_000_000), reference: z.string().trim().min(3).max(100) }), c.body);
    const result = await reconcileCashHandover(c.auth, c.params.riderId, b.amountPaise, b.reference);
    return new Reply(result, (result as { replayed?: boolean }).replayed ? 200 : 201);
  }, { perm: "finance.manage" }),
  route<A>("GET", "finance/ledger", async (c) => { const p = pageParams(c.query, 50, 200); return adminListLedger(c.query.get("riderId") ?? undefined, p.limit, p.offset); }, { perm: "finance.read" }),
  route<A>("GET", "finance/payouts", async (c) => { const p = pageParams(c.query, 50); return adminListPayouts(c.query.get("status") ?? undefined, p.limit, p.offset); }, { perm: "finance.read" }),
  route<A>("POST", "finance/payouts/:id/approve", async (c) => { await approvePayout(c.auth, c.params.id); return { ok: true }; }, { perm: "finance.approve" }),
  route<A>("POST", "finance/payouts/:id/paid", async (c) => { await markPayoutPaid(c.auth, c.params.id, parse(z.object({ payoutRef: z.string().min(6).max(80) }), c.body).payoutRef); return { ok: true }; }, { perm: "finance.manage" }),
  route<A>("POST", "finance/payouts/:id/provider", async (c) => processPayoutWithProvider(c.auth, c.params.id), { perm: "finance.manage" }),
  route<A>("POST", "finance/payouts/:id/failed", async (c) => { await markPayoutFailed(c.auth, c.params.id, parse(z.object({ reason: z.string().min(3).max(300) }), c.body).reason); return { ok: true }; }, { perm: "finance.manage" }),
  route<A>("POST", "finance/payouts/:id/reconcile", async (c) => { await reconcilePayout(c.auth, c.params.id, parse(z.object({ statementRef: z.string().min(3).max(80) }), c.body).statementRef); return { ok: true }; }, { perm: "finance.manage" }),
  route<A>("GET", "finance/batches", async () => adminListBatches(), { perm: "finance.read" }),
  route<A>("POST", "finance/batches", async (c) => new Reply(await createBatch(c.auth, parse(z.object({ note: z.string().max(200).optional() }).optional(), c.body)?.note), 201), { perm: "finance.manage" }),
  route<A>("POST", "finance/batches/:id/approve", async (c) => { await approveBatch(c.auth, c.params.id); return { ok: true }; }, { perm: "finance.approve" }),
  route<A>("GET", "finance/adjustments", async () => adminListAdjustments(), { perm: "finance.read" }),
  route<A>("POST", "finance/adjustments", async (c) => {
    const b = parse(z.object({ riderId: z.string().uuid(), amountPaise: z.number().int(), reason: z.string().min(5).max(300), kind: z.enum(["ADJUSTMENT", "BONUS", "REVERSAL"]).default("ADJUSTMENT"), taskId: z.string().uuid().optional() }), c.body);
    return new Reply(await createAdjustment(c.auth, b), 201);
  }, { perm: "finance.manage" }),
  route<A>("POST", "finance/adjustments/:id/approve", async (c) => { await decideAdjustment(c.auth, c.params.id, true); return { ok: true }; }, { perm: "finance.approve" }),
  route<A>("POST", "finance/adjustments/:id/reject", async (c) => { await decideAdjustment(c.auth, c.params.id, false); return { ok: true }; }, { perm: "finance.approve" }),

  /* configuration */
  route<A>("GET", "config", async () => ({ ...(await getConfigBundle()), notifications: await getJsonConfig("notifications", DEFAULT_NOTIFICATION_POLICY), emergency: await getJsonConfig("emergency", DEFAULT_EMERGENCY) }), { perm: "config.read" }),
  route<A>("PUT", "config/dispatch", async (c) => {
    const merged = { ...(await getDispatchConfig()), ...(c.body as object) };
    const v = parse(dispatchConfigSchema, merged);
    await setJsonConfig("dispatch", v, c.auth.adminId);
    await audit(db, { actorType: "ADMIN", actorId: c.auth.adminId, action: "config.dispatch_updated", entityType: "config", entityId: "dispatch", ip: c.ip, payload: c.body });
    return v;
  }, { perm: "config.dispatch" }),
  route<A>("PUT", "config/notifications", async (c) => {
    const v = parse(z.record(z.string(), z.array(z.enum(["IN_APP", "PUSH", "SMS"]))), c.body);
    await setJsonConfig("notifications", { ...DEFAULT_NOTIFICATION_POLICY, ...v }, c.auth.adminId);
    await audit(db, { actorType: "ADMIN", actorId: c.auth.adminId, action: "config.notifications_updated", entityType: "config", entityId: "notifications", ip: c.ip });
    return { ok: true };
  }, { perm: "config.dispatch" }),
  route<A>("PUT", "config/emergency", async (c) => {
    const v = parse(z.object({ nationalEmergency: z.string().max(20), ambulance: z.string().max(20), police: z.string().max(20), opsSupportPhone: z.string().max(20).nullable(), opsSupportHours: z.string().max(40) }), c.body);
    await setJsonConfig("emergency", v, c.auth.adminId);
    return v;
  }, { perm: "config.dispatch" }),
  route<A>("POST", "config/areas", async (c) => new Reply(await upsertArea(c.auth, null, parse(z.object({ city: z.string().min(2), state: z.string().min(2), name: z.string().min(2), status: status3 }).and(region), c.body) as never), 201), { perm: "config.areas" }),
  route<A>("PUT", "config/areas/:id", async (c) => upsertArea(c.auth, c.params.id, parse(z.object({ city: z.string().min(2), state: z.string().min(2), name: z.string().min(2), status: status3 }).and(region), c.body) as never), { perm: "config.areas" }),
  route<A>("POST", "config/zones", async (c) => new Reply(await upsertZone(c.auth, null, parse(z.object({ serviceAreaId: z.string().uuid(), name: z.string().min(2), status: status3 }).and(region), c.body) as never), 201), { perm: "config.areas" }),
  route<A>("PUT", "config/zones/:id", async (c) => upsertZone(c.auth, c.params.id, parse(z.object({ serviceAreaId: z.string().uuid(), name: z.string().min(2), status: status3 }).and(region), c.body) as never), { perm: "config.areas" }),
  route<A>("POST", "config/compensation", async (c) => new Reply(await upsertRule(c.auth, null, parseRule(c.body)), 201), { perm: "config.comp" }),
  route<A>("PUT", "config/compensation/:id", async (c) => upsertRule(c.auth, c.params.id, parseRule(c.body)), { perm: "config.comp" }),
  route<A>("POST", "config/compensation/preview", async (c) => previewCompensation(parse(z.object({ deliveryDistanceM: z.number().min(0), pickupDistanceM: z.number().min(0), at: z.string().datetime().optional() }), c.body)), { perm: "config.read" }),
  route<A>("GET", "incentives", async () => ({ referral: await getJsonConfig("rider_incentives", { referralRewardPaise: 0, referralDeliveriesToQualify: 3 }), campaigns: await listIncentiveCampaigns() }), { perm: "config.read" }),
  route<A>("PUT", "incentives/referral", async (c) => {
    const v = parse(z.object({ referralRewardPaise: z.number().int().min(0).max(100_000_000), referralDeliveriesToQualify: z.number().int().min(1).max(100) }), c.body);
    await setJsonConfig("rider_incentives", v, c.auth.adminId);
    await audit(db, { actorType: "ADMIN", actorId: c.auth.adminId, action: "incentive.referral_config_updated", entityType: "config", entityId: "rider_incentives", ip: c.ip, payload: v });
    return v;
  }, { perm: "config.comp" }),
  route<A>("POST", "incentives/campaigns", async (c) => {
    const key = c.req.headers.get("idempotency-key");
    if (!key || key.length < 8 || key.length > 100) throw E.badRequest("A valid Idempotency-Key header is required");
    const result = await saveIncentiveCampaign(c.auth.adminId, null, parse(campaignSchema, c.body), key);
    return new Reply(result, (result as { replayed?: boolean }).replayed ? 200 : 201);
  }, { perm: "config.comp" }),
  route<A>("PUT", "incentives/campaigns/:id", async (c) => saveIncentiveCampaign(c.auth.adminId, c.params.id, parse(campaignSchema, c.body)), { perm: "config.comp" }),

  /* support, audit */
  route<A>("GET", "support/tickets", async (c) => adminTickets(c.query.get("status") ?? undefined), { perm: "support.manage" }),
  route<A>("GET", "support/tickets/:id", async (c) => adminTicketDetail(c.params.id), { perm: "support.manage" }),
  route<A>("POST", "support/tickets/:id/reply", async (c) => {
    const b = parse(z.object({ body: z.string().max(2000).optional(), status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]).optional() }), c.body);
    const key = c.req.headers.get("idempotency-key") ?? undefined;
    if (key && (key.length < 8 || key.length > 100)) throw E.badRequest("Invalid Idempotency-Key header");
    await adminReply(c.auth, c.params.id, b.body ?? "", b.status, key);
    return { ok: true };
  }, { perm: "support.manage" }),
  route<A>("GET", "benefits/programs", async () => adminBenefitPrograms(), { perm: "support.manage" }),
  route<A>("POST", "benefits/programs", async (c) => {
    const b = parse(benefitProgramSchema, c.body);
    return new Reply(await saveBenefitProgram(c.auth, null, b), 201);
  }, { perm: "support.manage" }),
  route<A>("PUT", "benefits/programs/:id", async (c) => {
    const b = parse(benefitProgramSchema, c.body);
    return saveBenefitProgram(c.auth, c.params.id, b);
  }, { perm: "support.manage" }),
  route<A>("GET", "benefits/requests", async (c) => adminBenefitRequests(c.query.get("status") ?? undefined), { perm: "support.manage" }),
  route<A>("POST", "benefits/requests/:id", async (c) => {
    const b = parse(z.object({ status: z.enum(["CONTACTED", "ENROLLED", "DECLINED", "CLOSED"]), note: z.string().max(500).optional() }), c.body);
    return updateBenefitRequest(c.auth, c.params.id, b.status, b.note);
  }, { perm: "support.manage" }),
  route<A>("GET", "audit", async (c) => { const p = pageParams(c.query, 50, 200); return listAudit({ entityType: c.query.get("entityType") ?? undefined, entityId: c.query.get("entityId") ?? undefined, limit: p.limit, offset: p.offset }); }, { perm: "audit.read" }),
];

const benefitProgramSchema = z.object({
  name: z.string().trim().min(3).max(100),
  kind: z.enum(["INSURANCE", "VEHICLE_RENTAL", "MEDICAL", "OTHER"]),
  providerName: z.string().max(100).nullish(),
  description: z.string().trim().min(10).max(1500),
  eligibility: z.string().trim().min(3).max(500),
  contactUrl: z.string().url().max(500).nullish(),
  contactPhone: z.string().max(30).nullish(),
  status: z.enum(["ACTIVE", "PAUSED", "CLOSED"]).default("ACTIVE"),
});

function parseRule(body: unknown) {
  return parse(z.object({
    name: z.string().min(2).max(100), kind: z.enum(["BASE", "PER_KM", "PEAK", "CAMPAIGN", "CANCELLATION"]), params: z.record(z.string(), z.unknown()),
    priority: z.number().int().min(0).max(1000).default(100), active: z.boolean().default(true), startsAt: z.string().datetime().nullish(), endsAt: z.string().datetime().nullish(), serviceAreaId: z.string().uuid().nullish(),
  }), body);
}

const campaignSchema = z.object({
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().min(10).max(1000),
  deliveryTarget: z.number().int().min(1).max(1000),
  rewardPaise: z.number().int().min(1).max(100_000_000),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  active: z.boolean(),
});

void E; void ApiError; void eq; void deliveryTasks;
export const adminHandler = makeRouter<A>(adminRoutes, authenticateAdmin, "admin");
