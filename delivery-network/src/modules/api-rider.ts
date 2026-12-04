import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { deliveryTasks, notifications, riderPushTokens, riderSessions, riders } from "@/db/schema";
import { AVAILABILITY_STATUSES, EXCEPTION_REASONS, SUPPORT_CATEGORIES, type ExceptionReason } from "@/lib/constants";
import { E, Reply, makeRouter, parse, route } from "@/lib/http";
import { authenticateRider, requestRiderOtp, verifyRiderOtp, type RiderAuth } from "@/modules/auth";
import { ensureBaseline, getDispatchConfig, getJsonConfig, DEFAULT_EMERGENCY } from "@/modules/config";
import { bankSchema, riderSelfView, submitOnboarding, updateBank, updateProfile, uploadDocument } from "@/modules/riders";
import { getAvailability, ingestLocations, setAvailability } from "@/modules/availability";
import { respondToOffer } from "@/modules/dispatch";
import { customerContact, failDelivery, getRiderCurrent, reportException, riderAction, riderCancel, uploadProof } from "@/modules/lifecycle";
import { completeRiderTraining, completeRiderTrainingLesson, getRiderTraining } from "@/modules/rider-training";
import { createSosAlert, createVehicleChange, getRiderIncentives, riderPerformance, riderVehicleChanges } from "@/modules/rider-phase3";
import { earningsOverview, listLedger, listPayouts, requestPayout, riderCashStatus } from "@/modules/finance";
import { createTicket, riderCloseTicket, riderReply, riderTicketDetail, riderTickets } from "@/modules/ops";
import { riderBenefits, requestBenefit } from "@/modules/benefits";
import { getDirections } from "@/modules/routing";
import { audit } from "@/modules/core";
import type { TaskAction } from "@/lib/state-machine";

type R = RiderAuth;
const approved = { perm: "approved" } as const;

async function readFile(req: Request, field = "file"): Promise<{ buf: Buffer; form: FormData }> {
  const form = await req.formData();
  const f = form.get(field);
  if (!(f instanceof File)) throw E.badRequest(`Multipart field '${field}' (file) is required`);
  if (f.size > 6 * 1024 * 1024) throw E.badRequest("File exceeds 6 MB");
  return { buf: Buffer.from(await f.arrayBuffer()), form };
}

async function reload(id: string) {
  const [r] = await db.select().from(riders).where(eq(riders.id, id));
  return riderSelfView(r);
}

async function home(a: R) {
  await ensureBaseline();
  const self = await riderSelfView(a.rider);
  if (a.rider.onboardingStatus !== "APPROVED") return { rider: self, availability: null, current: { offer: null, active: null }, stats: null, recent: [], unread: 0, config: null };
  const cfg = await getDispatchConfig();
  const [availability, current, earn, recent, unread] = await Promise.all([
    getAvailability(a.riderId),
    getRiderCurrent(a.riderId),
    earningsOverview(a.riderId),
    db.execute(sql`SELECT t.id, t.order_ref, t.restaurant_name, t.status, t.delivered_at, t.distance_m,
        COALESCE((SELECT sum(amount_paise) FROM rider_earnings_ledger l WHERE l.task_id = t.id AND l.rider_id = t.rider_id),0)::int AS earned
      FROM delivery_tasks t WHERE t.rider_id = ${a.riderId}::uuid AND t.status IN ('DELIVERED','FAILED') ORDER BY t.terminal_at DESC NULLS LAST LIMIT 8`),
    db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.recipientType, "RIDER"), eq(notifications.recipientId, a.riderId), eq(notifications.channel, "IN_APP"), isNull(notifications.readAt))),
  ]);
  return {
    rider: self,
    availability: availability && { status: availability.status, pendingOffline: availability.goOfflineAfterTask, onlineSince: availability.onlineSince },
    current,
    stats: { today: earn.today, week: earn.week, balances: earn.balances },
    recent: (recent.rows as { id: string; order_ref: string; restaurant_name: string; status: string; delivered_at: string | null; distance_m: number; earned: number }[]).map((r) => ({ id: r.id, orderRef: r.order_ref, restaurantName: r.restaurant_name, status: r.status, at: r.delivered_at, distanceM: r.distance_m, earnedPaise: r.earned })),
    unread: unread[0].n,
    config: {
      trackingIntervalActiveSec: cfg.trackingIntervalActiveSec, trackingIntervalIdleSec: cfg.trackingIntervalIdleSec, offerTimeoutSec: cfg.offerTimeoutSec,
      requireProofPhoto: cfg.requireProofPhoto, customerWaitMinutes: cfg.customerWaitMinutes, tileUrl: process.env.MAP_TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    },
  };
}

const taskAct = (action: Exclude<TaskAction, "accept">) => async (c: { params: Record<string, string>; auth: R; body: unknown }) => riderAction(c.auth.riderId, c.params.id, action, c.body);

const routes = [
  route<R>("POST", "auth/request-otp", async (c) => {
    const b = parse(z.object({ phone: z.string().min(8).max(20) }), c.body);
    const r = await requestRiderOtp(b.phone, c.ip);
    return { expiresInSec: r.expiresInSec, ...(r.devCode ? { devCode: r.devCode, devNotice: "SMS provider not configured; development OTP returned in response." } : {}) };
  }, { public: true, rate: [8, 60] }),
  route<R>("POST", "auth/verify-otp", async (c) => {
    const b = parse(z.object({ phone: z.string().min(8).max(20), code: z.string().regex(/^\d{6}$/), deviceLabel: z.string().max(80).optional(), referralCode: z.string().trim().max(24).optional() }), c.body);
    const r = await verifyRiderOtp(b.phone, b.code, b.deviceLabel, c.ip, b.referralCode);
    return { token: r.token, expiresInDays: 30 };
  }, { public: true, rate: [12, 60] }),
  route<R>("POST", "auth/logout", async (c) => {
    await db.delete(riderPushTokens).where(eq(riderPushTokens.sessionId, c.auth.sessionId));
    await db.update(riderSessions).set({ revokedAt: new Date() }).where(eq(riderSessions.id, c.auth.sessionId));
    return { ok: true };
  }),
  route<R>("GET", "sessions", async (c) => {
    const rows = await db.select().from(riderSessions).where(and(eq(riderSessions.riderId, c.auth.riderId), isNull(riderSessions.revokedAt))).orderBy(desc(riderSessions.lastSeenAt));
    return rows.map((s) => ({ id: s.id, device: s.deviceLabel, lastSeenAt: s.lastSeenAt, createdAt: s.createdAt, current: s.id === c.auth.sessionId }));
  }),
  route<R>("DELETE", "sessions/:id", async (c) => {
    await db.delete(riderPushTokens).where(and(eq(riderPushTokens.sessionId, c.params.id), eq(riderPushTokens.riderId, c.auth.riderId)));
    await db.update(riderSessions).set({ revokedAt: new Date() }).where(and(eq(riderSessions.id, c.params.id), eq(riderSessions.riderId, c.auth.riderId)));
    return { ok: true };
  }),
  route<R>("GET", "me", async (c) => riderSelfView(c.auth.rider)),
  route<R>("POST", "push/token", async (c) => {
    const b = parse(z.object({ token: z.string().min(20).max(4096), platform: z.enum(["ANDROID", "IOS", "WEB"]).default("ANDROID"), deviceLabel: z.string().max(80).optional() }), c.body);
    await db.insert(riderPushTokens).values({
      riderId: c.auth.riderId,
      sessionId: c.auth.sessionId,
      token: b.token,
      platform: b.platform,
      deviceLabel: b.deviceLabel ?? null,
      lastSeenAt: new Date(),
    }).onConflictDoUpdate({
      target: riderPushTokens.token,
      set: { riderId: c.auth.riderId, sessionId: c.auth.sessionId, platform: b.platform, deviceLabel: b.deviceLabel ?? null, lastSeenAt: new Date(), failureCount: 0, lastError: null, updatedAt: new Date() },
    });
    return { ok: true };
  }, { rate: [10, 60] }),
  route<R>("DELETE", "push/token", async (c) => {
    const b = parse(z.object({ token: z.string().min(20).max(4096) }), c.body);
    await db.delete(riderPushTokens).where(and(eq(riderPushTokens.token, b.token), eq(riderPushTokens.riderId, c.auth.riderId)));
    return { ok: true };
  }),
  route<R>("GET", "home", async (c) => home(c.auth)),
  route<R>("GET", "navigation/directions", async (c) => {
    const b = parse(z.object({
      fromLat: z.coerce.number().min(-90).max(90), fromLng: z.coerce.number().min(-180).max(180),
      toLat: z.coerce.number().min(-90).max(90), toLng: z.coerce.number().min(-180).max(180),
    }), Object.fromEntries(c.query.entries()));
    return getDirections({ lat: b.fromLat, lng: b.fromLng }, { lat: b.toLat, lng: b.toLng });
  }, { ...approved, rate: [20, 60] }),
  route<R>("PUT", "profile", async (c) => { await updateProfile(c.auth.rider, c.body); return reload(c.auth.riderId); }),
  route<R>("PUT", "bank", async (c) => { parse(bankSchema, c.body); await updateBank(c.auth.rider, c.body); return reload(c.auth.riderId); }),
  route<R>("POST", "documents", async (c) => {
    const { buf, form } = await readFile(c.req);
    return new Reply(await uploadDocument(c.auth.rider, String(form.get("kind") ?? ""), buf), 201);
  }, { raw: true, rate: [20, 60] }),
  route<R>("POST", "onboarding/submit", async (c) => {
    await submitOnboarding(c.auth.rider, parse(z.object({ acceptTerms: z.boolean(), locationConsent: z.boolean() }), c.body));
    return reload(c.auth.riderId);
  }),
  route<R>("GET", "onboarding/training", async (c) => getRiderTraining(c.auth.riderId)),
  route<R>("POST", "onboarding/training/progress", async (c) => completeRiderTrainingLesson(c.auth.riderId, parse(z.object({ lessonId: z.string().min(1).max(60) }), c.body).lessonId), { rate: [20, 60] }),
  route<R>("POST", "onboarding/training/complete", async (c) => completeRiderTraining(c.auth.riderId, c.body), { rate: [10, 60] }),
  route<R>("GET", "config", async () => ({ emergency: await getJsonConfig("emergency", DEFAULT_EMERGENCY), categories: SUPPORT_CATEGORIES, exceptionReasons: EXCEPTION_REASONS })),
  route<R>("POST", "availability", async (c) => {
    const b = parse(z.object({ status: z.enum(AVAILABILITY_STATUSES), location: z.unknown().optional() }), c.body);
    return setAvailability(c.auth, b.status, b.location, c.ip);
  }, { ...approved, rate: [30, 60] }),
  route<R>("POST", "location", async (c) => ingestLocations(c.auth.riderId, c.body), { ...approved, rate: [90, 60] }),
  route<R>("GET", "offers/current", async (c) => (await getRiderCurrent(c.auth.riderId)).offer, approved),
  route<R>("POST", "offers/:id/accept", async (c) => respondToOffer(c.auth.riderId, c.params.id, "accept"), { ...approved, rate: [20, 60] }),
  route<R>("POST", "offers/:id/reject", async (c) => {
    const b = parse(z.object({ reason: z.string().max(200).optional() }).optional(), c.body);
    return respondToOffer(c.auth.riderId, c.params.id, "reject", b?.reason);
  }, { ...approved, rate: [20, 60] }),
  route<R>("GET", "deliveries/active", async (c) => (await getRiderCurrent(c.auth.riderId)).active, approved),
  route<R>("POST", "deliveries/:id/start-pickup", taskAct("start_pickup_route"), approved),
  route<R>("POST", "deliveries/:id/arrive", taskAct("arrive_restaurant"), approved),
  route<R>("POST", "deliveries/:id/pickup", taskAct("confirm_pickup"), approved),
  route<R>("POST", "deliveries/:id/start-delivery", taskAct("start_delivery"), approved),
  route<R>("POST", "deliveries/:id/complete", taskAct("complete"), { ...approved, rate: [20, 60] }),
  route<R>("POST", "deliveries/:id/proof", async (c) => { const { buf } = await readFile(c.req); return new Reply(await uploadProof(c.auth.riderId, c.params.id, buf), 201); }, { ...approved, raw: true, rate: [10, 60] }),
  route<R>("POST", "deliveries/:id/cancel", async (c) => {
    const b = parse(z.object({ code: z.string(), note: z.string().max(300).optional() }), c.body);
    await riderCancel(c.auth.riderId, c.params.id, b.code as ExceptionReason, b.note);
    return { ok: true };
  }, approved),
  route<R>("POST", "deliveries/:id/exception", async (c) => {
    const b = parse(z.object({ code: z.string(), note: z.string().max(300).optional(), location: z.object({ lat: z.number(), lng: z.number() }).optional() }), c.body);
    return reportException(c.auth.riderId, c.params.id, b.code as ExceptionReason, b.note, b.location);
  }, { ...approved, rate: [20, 60] }),
  route<R>("POST", "deliveries/:id/fail", async (c) => {
    const b = parse(z.object({ code: z.enum(["CUSTOMER_UNREACHABLE", "ADDRESS_INCORRECT"]) }).passthrough(), c.body);
    await failDelivery(c.auth.riderId, c.params.id, b.code, c.body);
    return { ok: true };
  }, approved),
  route<R>("GET", "deliveries/:id/contact", async (c) => customerContact(c.auth.riderId, c.params.id, c.ip), { ...approved, rate: [20, 60] }),
  route<R>("GET", "earnings", async (c) => earningsOverview(c.auth.riderId), approved),
  route<R>("GET", "performance", async (c) => riderPerformance(c.auth.riderId), approved),
  route<R>("GET", "incentives", async (c) => getRiderIncentives(c.auth.riderId), approved),
  route<R>("GET", "profile/vehicle-changes", async (c) => riderVehicleChanges(c.auth.riderId), approved),
  route<R>("POST", "profile/vehicle-changes", async (c) => {
    const b = parse(z.object({ vehicleType: z.enum(["BICYCLE", "SCOOTER", "BIKE", "EV_SCOOTER"]), vehicleRegistration: z.string().max(20).optional() }), c.body);
    const result = await createVehicleChange(c.auth.riderId, b);
    return new Reply(result, result.replayed ? 200 : 201);
  }, { ...approved, rate: [5, 60] }),
  route<R>("POST", "safety/sos", async (c) => {
    const b = parse(z.object({ location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(10000).optional(), recordedAt: z.string().datetime().optional() }).optional() }).optional(), c.body);
    const key = c.req.headers.get("idempotency-key");
    if (!key || key.length < 8 || key.length > 100) throw E.badRequest("A valid Idempotency-Key header is required");
    const result = await createSosAlert(c.auth.riderId, key, b?.location);
    return new Reply(result, result.replayed ? 200 : 201);
  }, { ...approved, rate: [5, 60] }),
  route<R>("GET", "ledger", async (c) => listLedger(c.auth.riderId, 30, (Math.max(1, Number(c.query.get("page") ?? 1)) - 1) * 30), approved),
  route<R>("GET", "payouts", async (c) => listPayouts(c.auth.riderId), approved),
  route<R>("GET", "cash", async (c) => riderCashStatus(c.auth.riderId), approved),
  route<R>("POST", "payouts/request", async (c) => new Reply(await requestPayout(c.auth.riderId, c.req.headers.get("idempotency-key") ?? undefined), 201), { ...approved, rate: [5, 60] }),
  route<R>("GET", "notifications", async (c) => {
    const rows = await db.select().from(notifications).where(and(eq(notifications.recipientType, "RIDER"), eq(notifications.recipientId, c.auth.riderId), eq(notifications.channel, "IN_APP"))).orderBy(desc(notifications.id)).limit(50);
    return rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, read: !!n.readAt, createdAt: n.createdAt }));
  }),
  route<R>("POST", "notifications/read", async (c) => {
    await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.recipientType, "RIDER"), eq(notifications.recipientId, c.auth.riderId), isNull(notifications.readAt)));
    return { ok: true };
  }),
  route<R>("GET", "support/tickets", async (c) => riderTickets(c.auth.riderId)),
  route<R>("GET", "benefits", async (c) => riderBenefits(c.auth.riderId)),
  route<R>("POST", "benefits/:id/request", async (c) => {
    const b = parse(z.object({ note: z.string().max(500).optional() }).optional(), c.body);
    return new Reply(await requestBenefit(c.auth.riderId, c.params.id, b?.note), 201);
  }, { rate: [10, 60] }),
  route<R>("POST", "support/tickets", async (c) => {
    const b = parse(z.object({ category: z.string(), subject: z.string().min(3).max(140), body: z.string().min(3).max(2000), taskId: z.string().uuid().optional() }), c.body);
    if (b.taskId) {
      const [t] = await db.select({ r: deliveryTasks.riderId }).from(deliveryTasks).where(eq(deliveryTasks.id, b.taskId));
      if (!t || t.r !== c.auth.riderId) throw E.notFound("Delivery not found");
    }
    const key = c.req.headers.get("idempotency-key") ?? undefined;
    if (key && (key.length < 8 || key.length > 100)) throw E.badRequest("Invalid Idempotency-Key header");
    const t = await createTicket(c.auth.riderId, b, key);
    if (!t.replayed) await audit(db, { actorType: "RIDER", actorId: c.auth.riderId, action: "ticket.created", entityType: "ticket", entityId: t.id, payload: { category: b.category } });
    return new Reply(t, t.replayed ? 200 : 201);
  }, { rate: [10, 60] }),
  route<R>("GET", "support/tickets/:id", async (c) => riderTicketDetail(c.auth.riderId, c.params.id)),
  route<R>("POST", "support/tickets/:id/messages", async (c) => {
    const key = c.req.headers.get("idempotency-key") ?? undefined;
    if (key && (key.length < 8 || key.length > 100)) throw E.badRequest("Invalid Idempotency-Key header");
    const replayed = await riderReply(c.auth.riderId, c.params.id, parse(z.object({ body: z.string().min(1).max(2000) }), c.body).body, key);
    return { ok: true, replayed };
  }, { rate: [20, 60] }),
  route<R>("POST", "support/tickets/:id/close", async (c) => { await riderCloseTicket(c.auth.riderId, c.params.id); return { ok: true }; }),
];

export const riderHandler = makeRouter<R>(routes, async (req, opts) => authenticateRider(req, opts), "rider");
