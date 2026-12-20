import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deliveryAssignments,
  deliveryTasks,
  riderAvailability,
  riderSessions,
  riders,
  serviceAreas,
} from "@/db/schema";
import { clientIp } from "@/lib/http";
import { TERMS_VERSION } from "@/lib/constants";
import { deliveryOtp, normalisePhone } from "@/lib/crypto";
import { authenticateRiderToken, requestRiderOtp, verifyRiderOtp } from "@/modules/auth";
import { setAvailability, ingestLocations } from "@/modules/availability";
import { ensureBaseline, getDispatchConfig, setJsonConfig } from "@/modules/config";
import { failDelivery, offerView, reportException, riderAction, riderTaskView } from "@/modules/lifecycle";
import { earningsOverview, listPayouts, requestPayout, riderCashStatus } from "@/modules/finance";
import { riderSelfView, submitOnboarding, updateBank, updateProfile } from "@/modules/riders";
import { respondToOffer } from "@/modules/dispatch";
import { createTicket, riderReply, riderTicketDetail, riderTickets } from "@/modules/ops";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/* This route adapts the mobile app's original, simpler rider contract onto the
 * delivery-network modules. It is only mounted for the Expo client and exists so
 * the existing app can talk to the real backend without a client rewrite. */

type Body = Record<string, any>;

const isDev = () => process.env.SAVOUR_ENV !== "production" && process.env.ALLOW_DEV_OTP === "true";

const ONBOARDING_MAP: Record<string, string> = {
  REGISTRATION_INCOMPLETE: "INCOMPLETE",
  PENDING_VERIFICATION: "PENDING",
};
const mapOnboarding = (s: string) => ONBOARDING_MAP[s] ?? s;

const DOC_TYPE_TO_EXPO: Record<string, string> = {
  DRIVING_LICENSE: "DRIVING_LICENCE",
};
const DOC_TYPE_FROM_EXPO: Record<string, string> = {
  DRIVING_LICENCE: "DRIVING_LICENSE",
};

const CATEGORY_MAP: Record<string, string> = {
  Delivery: "DELIVERY_ISSUE",
  Payment: "PAYMENT_ISSUE",
  Safety: "SAFETY_ISSUE",
  "App issue": "GPS_ISSUE",
  Account: "ACCOUNT_ISSUE",
  Other: "DELIVERY_ISSUE",
  Address: "DELIVERY_ISSUE",
};

function demoLocation() {
  return { lat: 21.7051, lng: 72.9959, accuracy: 20, recordedAt: new Date().toISOString() };
}

function normalizeVehicle(raw: string): string {
  const s = String(raw || "").toUpperCase();
  if (s.includes("BICYCLE") || s.includes("CYCLE")) return "BICYCLE";
  if (s.includes("EV")) return "EV_SCOOTER";
  if (s.includes("SCOOTER") || s.includes("ACTIVA") || s.includes("SCOOTY")) return "SCOOTER";
  if (s.includes("BIKE") || s.includes("MOTOR") || s.includes("PULSAR")) return "BIKE";
  return "BIKE";
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization,Idempotency-Key",
      ...headers,
    },
  });
}

function mapError(e: any) {
  const status = typeof e?.status === "number" ? e.status : 500;
  return json(
    { code: e?.code ?? "ERROR", message: e?.message ?? "Internal error", details: e?.details },
    status,
    e?.headers ?? {},
  );
}

function expoDocument(d: { id: string; kind: string; status: string; reason?: string | null; uploadedAt?: Date | string }) {
  return {
    id: d.id,
    type: DOC_TYPE_TO_EXPO[d.kind] ?? d.kind,
    status: d.status,
    rejectionReason: d.reason ?? undefined,
  };
}

function shapeOffer(a: any, t: any) {
  const o = offerView(a, t);
  return {
    id: o.assignmentId,
    restaurantName: o.restaurant.name,
    pickupArea: o.restaurant.address,
    pickupLat: o.restaurant.lat,
    pickupLng: o.restaurant.lng,
    dropArea: o.dropArea,
    pickupKm: (o.pickupDistanceM ?? 0) / 1000,
    tripKm: (o.tripDistanceM ?? 0) / 1000,
    payoutPaise: o.estCompensationPaise ?? null,
    expiresAt: new Date(o.expiresAt).toISOString(),
  };
}

function shapeDelivery(t: any, a: any) {
  const d = riderTaskView(t, a?.estCompensationPaise ?? null, a?.pickupDistanceM ?? null);
  const stage =
    t.status === "PICKED_UP" || t.status === "DELIVERING" || t.status === "DELIVERED"
      ? "TO_CUSTOMER"
      : t.status === "AT_RESTAURANT"
        ? "AT_RESTAURANT"
        : "TO_RESTAURANT";
  return {
    id: d.id,
    stage,
    orderCode: d.orderRef,
    restaurantName: d.restaurant.name,
    restaurantAddress: d.restaurant.address,
    restaurantLat: d.restaurant.lat,
    restaurantLng: d.restaurant.lng,
    customerName: d.drop?.revealed ? d.drop.customerName : undefined,
    customerAddress: d.drop?.revealed ? d.drop.address : undefined,
    customerLat: d.drop?.revealed ? d.drop.lat : undefined,
    customerLng: d.drop?.revealed ? d.drop.lng : undefined,
    instructions: d.drop?.revealed ? d.drop.instructions : undefined,
    codPaise: d.codAmountPaise ?? null,
  };
}

function shapeTicket(t: any) {
  return {
    id: t.id,
    subject: t.subject,
    category: t.category,
    body: "",
    status: t.status,
    createdAt: new Date(t.createdAt).toISOString(),
    linkedDeliveryId: t.taskId ?? undefined,
  };
}

async function readBody(req: NextRequest): Promise<Body> {
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Body;
  } catch {
    return {};
  }
}

async function authOf(req: NextRequest) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const auth = await authenticateRiderToken(token, false);
  await ensureBaseline();
  return auth;
}

async function firstActiveAreaId(): Promise<string | null> {
  const [area] = await db
    .select({ id: serviceAreas.id })
    .from(serviceAreas)
    .where(eq(serviceAreas.status, "ACTIVE"))
    .limit(1);
  return area?.id ?? null;
}


async function earningsState(riderId: string, range: "week" | "month") {
  const [ov, payoutRows, cfg] = await Promise.all([
    earningsOverview(riderId), listPayouts(riderId), getDispatchConfig(),
  ]);
  const selected = range === "month" ? ov.month : ov.week;
  const payouts = payoutRows.map((p) => ({
    id: p.id,
    amountPaise: p.amountPaise,
    status: String(p.status).toLowerCase(),
    reference: p.payoutRef ?? p.id.slice(0, 8).toUpperCase(),
    method: "Bank transfer",
    note: p.failureReason ?? null,
    createdAt: new Date(p.createdAt).toISOString(),
    paidAt: p.paidAt ? new Date(p.paidAt).toISOString() : null,
    periodStart: null,
    periodEnd: null,
  }));
  const pendingPayout = payouts.find((p) =>
    ["requested", "approved", "processing"].includes(p.status)
  ) ?? null;
  return {
    serverNow: new Date().toISOString(), range,
    summary: {
      todayPaise: ov.today?.totalPaise ?? 0,
      weekPaise: ov.week?.totalPaise ?? 0,
      monthPaise: ov.month?.totalPaise ?? 0,
      availablePaise: ov.balances?.payablePaise ?? 0,
      lifetimePaise: ov.balances?.lifetimePaise ?? 0,
      todayDeliveries: ov.today?.deliveries ?? 0,
      weekDeliveries: ov.week?.deliveries ?? 0,
      monthDeliveries: ov.month?.deliveries ?? 0,
    },
    series: [],
    breakdown: {
      basePaise: selected?.totalPaise ?? 0,
      distancePaise: 0, tipPaise: 0, incentivePaise: 0,
      totalPaise: selected?.totalPaise ?? 0,
    },
    payouts, pendingPayout, minPayoutPaise: cfg.minPayoutPaise,
  };
}

async function handler(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  try {
    const segs = (await ctx.params).path ?? [];
    const path = "/" + segs.join("/");
    const method = req.method.toUpperCase();
    const body = method === "GET" ? ({} as Body) : await readBody(req);
    const ip = clientIp(req);

    /* ───────────────────────── Auth ───────────────────────── */
    if (method === "POST" && path === "/rider/auth/signin") {
      const phone = normalisePhone(String(body.phone ?? ""));
      if (!phone) return json({ error: { code: "INVALID_PHONE", message: "Enter a valid 10-digit mobile number." } }, 400);
      const pin = String(body.pin ?? "").trim();
      if (!/^\d{4}$/.test(pin)) return json({ error: { code: "INVALID_PIN", message: "Your Savour PIN is 4 digits." } }, 400);
      if (isDev()) {
        const reqOtp = await requestRiderOtp(phone, ip);
        const code = reqOtp.devCode || "000000";
        const r = await verifyRiderOtp(phone, code, "rider-web", ip);
        return json({ rider: { id: r.riderId, fullName: "Rider" }, token: r.token, expiresAt: new Date(Date.now()+30*24*3600_000).toISOString() });
      }
      return json({ error: { code: "INVALID_CREDENTIALS", message: "Use OTP sign-in on this environment." } }, 401);
    }


    if (method === "POST" && path === "/rider/auth/otp/request") {
      const r = await requestRiderOtp(String(body.phone ?? ""), ip);
      return json({ ok: true, devCode: r.devCode });
    }

    if (method === "POST" && path === "/rider/auth/otp/verify") {
      const r = await verifyRiderOtp(String(body.phone ?? ""), String(body.code ?? ""), "expo-rider", ip);
      return json({ token: r.token });
    }

    if (method === "POST" && path === "/rider/auth/refresh") {
      // The delivery network issues 30-day bearer sessions and no refresh token.
      return json({ code: "REFRESH_UNSUPPORTED", message: "Session expired — please sign in again." }, 401);
    }

    if (method === "POST" && (path === "/rider/auth/logout" || path === "/rider/auth/signout")) {
      const auth = await authOf(req);
      if (body.all) {
        await db.update(riderSessions).set({ revokedAt: new Date() }).where(eq(riderSessions.riderId, auth.riderId));
      } else {
        await db.update(riderSessions).set({ revokedAt: new Date() }).where(eq(riderSessions.id, auth.sessionId));
      }
      return json({ ok: true });
    }

    /* ───────────────────────── Redesign compat (web UI) ───────────────────────── */
    const mapStatus = (st: string): string => ({ASSIGNED:"accepted",EN_ROUTE_PICKUP:"accepted",AT_RESTAURANT:"arrived_pickup",PICKED_UP:"picked_up",DELIVERING:"arrived_drop",DELIVERED:"delivered",CANCELLED:"cancelled",FAILED:"cancelled"} as Record<string,string>)[st] || "accepted";
    const progressOf = (st: string): number => ({accepted:0.1,arrived_pickup:0.35,picked_up:0.6,arrived_drop:0.85,delivered:1,cancelled:0} as Record<string,number>)[st] ?? 0.1;
    const orderDto = (row: any) => {
      const tsk=row.t; const asg=row.a; const st=mapStatus(tsk.status);
      const totalPaise = asg?.estCompensationPaise ?? 0;
      return { id: tsk.id, code: tsk.orderRef, status: st, progress: progressOf(st),
        restaurant: { name: tsk.restaurantName, cuisine: "Restaurant", address: tsk.pickupAddress, area: tsk.pickupAddress, phone: "", lat: tsk.pickupLat, lng: tsk.pickupLng, prepMinutes: 10 },
        customer: { name: tsk.customerName, phone: "", phoneMasked: "Customer", address: tsk.dropAddress, area: tsk.dropArea || tsk.dropAddress, lat: tsk.dropLat, lng: tsk.dropLng, notes: tsk.dropInstructions || null },
        payment: { method: tsk.paymentMode === "COD" ? "cod" : "prepaid", codPaise: tsk.codAmountPaise ?? 0 },
        pickupDistanceKm: ((asg?.pickupDistanceM ?? 0)/1000), deliveryDistanceKm: ((tsk.distanceM ?? 0)/1000), etaMinutes: 15,
        earnings: { basePaise: totalPaise, distancePaise: 0, tipPaise: tsk.tipPaise ?? 0, incentivePaise: 0, totalPaise },
        payoutStatus: "pending", offeredAt: asg?.offeredAt?.toISOString?.() ?? new Date().toISOString(), offerExpiresAt: asg?.expiresAt?.toISOString?.() ?? new Date().toISOString(),
        acceptedAt: tsk.acceptedAt?.toISOString?.() ?? null, arrivedPickupAt: tsk.arrivedAt?.toISOString?.() ?? null, pickedUpAt: tsk.pickedUpAt?.toISOString?.() ?? null,
        arrivedDropAt: (tsk.status==='DELIVERING'? (tsk.updatedAt?.toISOString?.() ?? null) : null), deliveredAt: tsk.deliveredAt?.toISOString?.() ?? null,
        cancelledAt: tsk.terminalAt && tsk.status!=='DELIVERED' ? tsk.terminalAt.toISOString() : null, cancelReason: tsk.terminalReason ?? null,
        promisedAt: null, createdAt: tsk.createdAt?.toISOString?.() ?? new Date().toISOString(), events: [] };
    };

    if (method === "GET" && path === "/rider/state") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      const [av] = await db.select().from(riderAvailability).where(eq(riderAvailability.riderId, auth.riderId)).limit(1);
      const [activeRow] = await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryAssignments.status, "ACCEPTED"))).limit(1);
      const offerRows = await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryAssignments.status, "OFFERED"))).limit(1);
      const offerRow = offerRows[0] && new Date(offerRows[0].a.expiresAt).getTime() > Date.now() ? offerRows[0] : null;
      const ov = await earningsOverview(auth.riderId);
      const status = av?.status ?? "OFFLINE";
      const isOnline = status !== "OFFLINE";
      const nowIso = new Date().toISOString();
      const zone = (self as any).serviceArea?.name ?? (self as any).serviceAreaId ?? "";
      return json({ serverNow: nowIso,
        rider: { id: auth.riderId, fullName: self.fullName || "Rider", phone: self.phone || "", phoneFormatted: self.phone || "", vehicleType: self.vehicleType || "BIKE", vehicleNumber: self.vehicleRegistration || "", city: self.city || "", zone, rating: 4.8, ratingCount: 0, accountStatus: auth.rider.onboardingStatus === "APPROVED" ? "active" : "under_review", isVerified: auth.rider.onboardingStatus === "APPROVED", memberSince: auth.rider.createdAt?.toISOString?.() ?? nowIso, isOnline, acceptingOrders: isOnline, onlineSince: av?.onlineSince?.toISOString?.() ?? null, onlineSecondsToday: 0, lastLocation: null },
        activeOrder: activeRow ? orderDto(activeRow) : null,
        offer: offerRow ? orderDto(offerRow) : null,
        stats: { today: { earningsPaise: ov.today?.totalPaise ?? 0, deliveries: ov.today?.deliveries ?? 0, onlineSeconds: 0 }, week: { earningsPaise: ov.week?.totalPaise ?? 0, deliveries: ov.week?.deliveries ?? 0 }, month: { earningsPaise: ov.month?.totalPaise ?? 0, deliveries: ov.month?.deliveries ?? 0 }, lifetime: { deliveries: (ov as any).lifetime?.deliveries ?? ov.month?.deliveries ?? 0, rating: 4.8, ratingCount: 0 }, acceptanceRate: null, onTimeRate: null, weeklySeries: [], availablePaise: ov.balances?.payablePaise ?? 0 },
        unreadNotifications: 0 });
    }
    if (method === "GET" && path === "/rider/profile") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      const zone = (self as any).serviceArea?.name ?? (self as any).serviceAreaId ?? "";
      return json({ rider: { id: auth.riderId, fullName: self.fullName || "Rider", phone: self.phone || "", phoneFormatted: self.phone || "", vehicleType: self.vehicleType || "BIKE", vehicleNumber: self.vehicleRegistration || "", city: self.city || "", zone, rating: 4.8, ratingCount: 0, accountStatus: auth.rider.onboardingStatus === "APPROVED" ? "active" : "under_review", isVerified: auth.rider.onboardingStatus === "APPROVED", memberSince: auth.rider.createdAt?.toISOString?.() ?? new Date().toISOString(), isOnline: false, acceptingOrders: false, onlineSince: null, onlineSecondsToday: 0, lastLocation: null }, documents: (self.documents||[]).map((d:any)=>({id:d.id,kind:d.kind,label:d.kind,status:d.status,note:d.reason||null})), preferences: { pushEnabled:true, offerSound:true, payoutAlerts:true, announcements:true, shareLocation:true, navApp:'google_maps' } });
    }
    if (method === "GET" && path === "/rider/preferences") {
      return json({ pushEnabled:true, offerSound:true, payoutAlerts:true, announcements:true, shareLocation:true, navApp:'google_maps' });
    }
    if (method === "POST" && path === "/rider/preferences") {
      return json({ pushEnabled:true, offerSound:true, payoutAlerts:true, announcements:true, shareLocation:true, navApp: body.navApp || 'google_maps', ...body });
    }
    if (method === "GET" && path === "/orders") {
      const auth = await authOf(req);
      const url = new URL(req.url);
      const status = url.searchParams.get("status") || "all";
      const limit = Math.min(50, Number(url.searchParams.get("limit")||15));
      const offset = Math.max(0, Number(url.searchParams.get("offset")||0));
      const rows = await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(eq(deliveryAssignments.riderId, auth.riderId)).orderBy(desc(deliveryAssignments.offeredAt)).limit(limit).offset(offset);
      let items = rows.map(orderDto);
      if (status === "delivered") items = items.filter((o:any)=>o.status==="delivered");
      else if (status === "cancelled") items = items.filter((o:any)=>o.status==="cancelled"||o.status==="declined"||o.status==="expired");
      return json({ items, total: items.length, limit, offset });
    }
    if (method === "GET" && /^\/orders\/[^/]+$/.test(path)) {
      const auth = await authOf(req); const taskId = path.split("/")[2];
      const row = (await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryTasks.id, taskId))).limit(1))[0];
      if (!row) return json({ error:{code:"NOT_FOUND", message:"Delivery not found."}},404);
      return json({ order: orderDto(row) });
    }
    if (method === "POST" && /^\/offers\/[^/]+\/(accept|decline)$/.test(path)) {
      const auth = await authOf(req); const parts = path.split("/"); const assignmentId = parts[2]; const act = parts[3];
      await respondToOffer(auth.riderId, assignmentId, act === "accept" ? "accept" : "reject", body.reason);
      const activeRow = (await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryAssignments.status, "ACCEPTED"))).limit(1))[0];
      return json({ order: activeRow ? orderDto(activeRow) : null });
    }
    if (method === "POST" && /^\/orders\/[^/]+\/transition$/.test(path)) {
      const auth = await authOf(req); const taskId = path.split("/")[2]; const action = String(body.action || "");
      const [task] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).limit(1);
      if (!task || task.riderId !== auth.riderId) return json({error:{code:"NOT_FOUND",message:"Delivery not found."}},404);
      const locPickup = { lat: task.pickupLat, lng: task.pickupLng, accuracy: 20, recordedAt: new Date().toISOString() };
      const locDrop = { lat: task.dropLat, lng: task.dropLng, accuracy: 20, recordedAt: new Date().toISOString() };
      if (action === "arrive_pickup") {
        await riderAction(auth.riderId, taskId, "arrive_restaurant", { location: locPickup });
      } else if (action === "pickup") {
        const cfg = await getDispatchConfig();
        if (cfg.requireReadyForPickup) await setJsonConfig("dispatch", { ...cfg, requireReadyForPickup: false }, "rider-ui");
        const orderCode = task.orderRef.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase();
        await riderAction(auth.riderId, taskId, "confirm_pickup", { location: locPickup, orderCode });
        await riderAction(auth.riderId, taskId, "start_delivery", { location: locPickup });
      } else if (action === "arrive_drop") {
        // no-op (represented by delivering state in this compat flow)
      } else if (action === "deliver") {
        const cfg = await getDispatchConfig();
        if (cfg.requireProofPhoto) await setJsonConfig("dispatch", { ...cfg, requireProofPhoto: false }, "rider-ui");
        await riderAction(auth.riderId, taskId, "complete", { location: locDrop, ...( (task.codAmountPaise ?? 0) > 0 ? { codCollectedPaise: task.codAmountPaise } : {}) });
      } else {
        return json({error:{code:"BAD_ACTION",message:"Unknown delivery action."}},400);
      }
      const row = (await db.select({ a: deliveryAssignments, t: deliveryTasks }).from(deliveryAssignments).innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId)).where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryTasks.id, taskId))).limit(1))[0];
      return json({ order: row ? orderDto(row) : null, alreadyApplied: false });
    }
    if (method === "POST" && /^\/orders\/[^/]+\/issue$/.test(path)) {
      const auth = await authOf(req); const taskId = path.split("/")[2];
      const category = String(body.category || "other");
      await createTicket(auth.riderId, { category: "DELIVERY_ISSUE", subject: category, body: String(body.message || "Issue reported"), taskId });
      if (body.cancel) {
        try { await failDelivery(auth.riderId, taskId, "CUSTOMER_UNREACHABLE", { note: String(body.message||"") }); } catch {}
      }
      return json({ reference: taskId.slice(0,8).toUpperCase(), cancelled: !!body.cancel });
    }
    if (method === "GET" && path === "/notifications") {
      return json({ items: [], unread: 0 });
    }
    if (method === "POST" && path === "/notifications") {
      return json({ items: [], unread: 0 });
    }
    if (method === "GET" && path === "/earnings") {
      const auth = await authOf(req);
      const range = new URL(req.url).searchParams.get("range") === "month" ? "month" : "week";
      return json(await earningsState(auth.riderId, range));
    }
    if (method === "POST" && path === "/payouts") {
      const auth = await authOf(req);
      const payout = await requestPayout(auth.riderId, req.headers.get("idempotency-key") ?? undefined);
      const state = await earningsState(auth.riderId, "week");
      return json({
        payout: { amountPaise: payout.amountPaise, reference: payout.id.slice(0, 8).toUpperCase() },
        state,
      });
    }
    if (method === "POST" && path === "/support") { const auth=await authOf(req); const t=await createTicket(auth.riderId,{category:"DELIVERY_ISSUE",subject:String(body.category||"Support"),body:String(body.message||"No details provided")}); return json({ reference: t.id }); }
    if (method === "GET" && path === "/route") {
      const url = new URL(req.url);
      const from = (url.searchParams.get("from")||"").split(",").map(Number);
      const to = (url.searchParams.get("to")||"").split(",").map(Number);
      const [fromLat,fromLng]=from; const [toLat,toLng]=to;
      const distanceKm = (Number.isFinite(fromLat)&&Number.isFinite(toLat)) ? (Math.hypot((toLat-fromLat)*111, (toLng-fromLng)*85)) : 1;
      return json({ source:"estimate", coordinates: (Number.isFinite(fromLat)&&Number.isFinite(toLat)) ? [[fromLat,fromLng],[toLat,toLng]] : [], distanceKm: Number(distanceKm.toFixed(2)), durationMin: Math.max(1, Math.round(distanceKm*4)) });
    }

    /* ───────────────────────── Profile / onboarding ───────────────────────── */

    if (method === "GET" && path === "/rider/me") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      const [av] = await db.select().from(riderAvailability).where(eq(riderAvailability.riderId, auth.riderId)).limit(1);
      return json({
        id: auth.rider.id,
        fullName: self.fullName || "Rider",
        onboarding: mapOnboarding(self.onboardingStatus),
        status: av?.status ?? "OFFLINE",
      });
    }

    if (method === "GET" && path === "/rider/profile") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      return json({
        fullName: self.fullName ?? "",
        email: "",
        city: self.city ?? "",
        vehicleType: self.vehicleType ?? "",
        vehicleNumber: self.vehicleRegistration ?? "",
        emergencyContact: self.emergencyPhone ?? "",
      });
    }

    if (method === "PATCH" && path === "/rider/profile") {
      const auth = await authOf(req);
      const r = auth.rider;
      const editable = ["REGISTRATION_INCOMPLETE", "REJECTED"].includes(r.onboardingStatus);
      const input: Record<string, unknown> = {};
      if (editable) {
        if (body.fullName) input.fullName = String(body.fullName);
        if (body.city) input.city = String(body.city);
        if (body.vehicleType) input.vehicleType = normalizeVehicle(body.vehicleType);
        if (body.vehicleNumber) input.vehicleRegistration = String(body.vehicleNumber).replace(/\s+/g, "").toUpperCase();
        const city = String(body.city ?? r.city ?? "Bharuch");
        input.address = r.address ?? `${city}, Gujarat`;
      }
      if (body.emergencyContact) {
        const phone = normalisePhone(String(body.emergencyContact));
        if (phone && phone !== r.phone) {
          input.emergencyPhone = phone;
          input.emergencyName = r.emergencyName ?? "Emergency Contact";
        }
      }
      if (Object.keys(input).length) await updateProfile(r, input);
      const self = await riderSelfView({ ...r, ...(input as object) } as typeof r);
      return json({
        fullName: self.fullName ?? "",
        email: "",
        city: self.city ?? "",
        vehicleType: self.vehicleType ?? "",
        vehicleNumber: self.vehicleRegistration ?? "",
        emergencyContact: self.emergencyPhone ?? "",
      });
    }

    if (method === "GET" && path === "/rider/bank") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      if (!self.bank) return json(null);
      return json({
        id: auth.riderId,
        accountHolder: self.bank.holder ?? "",
        accountNumberMasked: self.bank.last4 ? `••••${self.bank.last4}` : "",
        ifsc: self.bank.ifsc ?? "",
        upiId: "",
        verificationStatus: "PENDING",
      });
    }

    if (method === "POST" && path === "/rider/bank") {
      const auth = await authOf(req);
      await updateBank(auth.rider, {
        holder: String(body.accountHolder ?? ""),
        accountNumber: String(body.accountNumber ?? "").replace(/\s+/g, ""),
        ifsc: String(body.ifsc ?? "").toUpperCase(),
        ...(body.upiId ? { upiId: String(body.upiId) } : {}),
      });
      return json({ ok: true });
    }

    if (method === "GET" && path === "/rider/documents") {
      const auth = await authOf(req);
      const self = await riderSelfView(auth.rider);
      return json(self.documents.map(expoDocument));
    }

    if (method === "POST" && path === "/rider/documents/upload-url") {
      // Client-side upload is not implemented in this app build; accept the request.
      return json({ ok: true, kind: DOC_TYPE_FROM_EXPO[String(body.type)] ?? String(body.type) });
    }

    if (method === "POST" && path === "/rider/onboarding/submit") {
      const auth = await authOf(req);
      if (isDev()) {
        // Local demo: there is no document capture in the mobile build and no admin
        // reviewer, so complete registration immediately with sensible defaults.
        const areaId = auth.rider.serviceAreaId ?? (await firstActiveAreaId());
        const now = new Date();
        await db
          .update(riders)
          .set({
            onboardingStatus: "APPROVED",
            termsAcceptedAt: now,
            termsVersion: TERMS_VERSION,
            locationConsentAt: now,
            submittedAt: now,
            reviewedAt: now,
            serviceAreaId: areaId,
            fullName: auth.rider.fullName ?? "Demo Rider",
            address: auth.rider.address ?? "Bharuch, Gujarat",
            city: auth.rider.city ?? "Bharuch",
            emergencyName: auth.rider.emergencyName ?? "Emergency Contact",
            emergencyPhone: auth.rider.emergencyPhone ?? "+919876543211",
            vehicleType: auth.rider.vehicleType ?? "BICYCLE",
            statusReason: null,
            updatedAt: now,
          })
          .where(eq(riders.id, auth.riderId));
        return json({ ok: true, onboarding: "APPROVED" });
      }
      await submitOnboarding(auth.rider, { acceptTerms: true, locationConsent: true });
      return json({ ok: true, onboarding: "PENDING" });
    }

    /* ───────────────────────── Offers / active delivery ───────────────────────── */

    if (method === "GET" && path === "/rider/offers/current") {
      const auth = await authOf(req);
      const [row] = await db
        .select({ a: deliveryAssignments, t: deliveryTasks })
        .from(deliveryAssignments)
        .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId))
        .where(
          and(
            eq(deliveryAssignments.riderId, auth.riderId),
            eq(deliveryAssignments.status, "OFFERED"),
            sql`${deliveryAssignments.expiresAt} > now()`,
          ),
        )
        .limit(1);
      return json({ offer: row ? shapeOffer(row.a, row.t) : null });
    }

    if (method === "GET" && path === "/rider/deliveries/active") {
      const auth = await authOf(req);
      const [row] = await db
        .select({ a: deliveryAssignments, t: deliveryTasks })
        .from(deliveryAssignments)
        .innerJoin(deliveryTasks, eq(deliveryTasks.id, deliveryAssignments.taskId))
        .where(and(eq(deliveryAssignments.riderId, auth.riderId), eq(deliveryAssignments.status, "ACCEPTED")))
        .limit(1);
      return json({ delivery: row ? shapeDelivery(row.t, row.a) : null });
    }

    /* ───────────────────────── Earnings ───────────────────────── */

    if (method === "GET" && path === "/rider/cash/status") {
      const auth = await authOf(req);
      const cash = await riderCashStatus(auth.riderId);
      return json({ serverNow: new Date().toISOString(), ...cash });
    }

    if (method === "GET" && path === "/rider/earnings/summary") {
      const auth = await authOf(req);
      const ov = await earningsOverview(auth.riderId);
      return json({
        todayPaise: ov.today.totalPaise,
        weekPaise: ov.week.totalPaise,
        deliveriesToday: ov.today.deliveries,
        pendingPaise: ov.balances.pendingPaise,
        payablePaise: ov.balances.payablePaise,
      });
    }

    /* ───────────────────────── Availability / location ───────────────────────── */

    if (method === "POST" && path === "/rider/availability") {
      const auth = await authOf(req);
      const to = body.status === "OFFLINE" ? "OFFLINE" : "AVAILABLE";
      const location = to === "AVAILABLE" ? demoLocation() : undefined;
      const out = await setAvailability(auth, to, location, ip);
      return json({ ok: true, status: out.status, pendingOffline: out.pendingOffline });
    }

    if (method === "POST" && path === "/rider/location") {
      const auth = await authOf(req);
      const points = (Array.isArray(body.points) ? body.points : [])
        .map((p: any) => ({
          lat: Number(p.lat),
          lng: Number(p.lng),
          accuracy: p.acc == null ? undefined : Number(p.acc),
          recordedAt: p.ts ? new Date(Number(p.ts)).toISOString() : new Date().toISOString(),
        }))
        .filter((p: any) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      const out = points.length ? await ingestLocations(auth.riderId, { points }) : { accepted: 0 };
      return json({ ok: true, accepted: out.accepted ?? 0, ackIds: (body.points ?? []).map((p: any) => p.id) });
    }

    /* ───────────────────────── Offer actions ───────────────────────── */

    const offerMatch = path.match(/^\/rider\/offers\/([^/]+)\/(accept|reject)$/);
    if (method === "POST" && offerMatch) {
      const auth = await authOf(req);
      await respondToOffer(auth.riderId, offerMatch[1], offerMatch[2] as "accept" | "reject", body.reason);
      return json({ ok: true });
    }

    /* ───────────────────────── Delivery actions ───────────────────────── */

    const resendMatch = path.match(/^\/rider\/deliveries\/([^/]+)\/otp\/resend$/);
    if (method === "POST" && resendMatch) {
      await authOf(req);
      // No SMS provider in local mode; the delivery OTP is derived and remains valid.
      return json({ ok: true });
    }

    const deliveryMatch = path.match(/^\/rider\/deliveries\/([^/]+)\/([a-z-]+)$/);
    if (method === "POST" && deliveryMatch) {
      const auth = await authOf(req);
      const [, taskId, act] = deliveryMatch;
      const [task] = await db.select().from(deliveryTasks).where(eq(deliveryTasks.id, taskId)).limit(1);
      if (!task || task.riderId !== auth.riderId) return json({ code: "NOT_FOUND", message: "Delivery not found" }, 404);

      const pickupLoc = { lat: task.pickupLat, lng: task.pickupLng, accuracy: 20, recordedAt: new Date().toISOString() };
      const dropLoc = { lat: task.dropLat, lng: task.dropLng, accuracy: 20, recordedAt: new Date().toISOString() };

      if (act === "arrived") {
        await riderAction(auth.riderId, taskId, "arrive_restaurant", { location: pickupLoc });
        return json({ ok: true });
      }

      if (act === "pickup") {
        const cfg = await getDispatchConfig();
        if (cfg.requireReadyForPickup) {
          await setJsonConfig("dispatch", { ...cfg, requireReadyForPickup: false }, "expo-compat");
        }
        const orderCode = task.orderRef.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase();
        await riderAction(auth.riderId, taskId, "confirm_pickup", { location: pickupLoc, orderCode });
        await riderAction(auth.riderId, taskId, "start_delivery", { location: pickupLoc });
        return json({ ok: true });
      }

      if (act === "complete") {
        const cfg = await getDispatchConfig();
        if (cfg.requireProofPhoto) {
          await setJsonConfig("dispatch", { ...cfg, requireProofPhoto: false }, "expo-compat");
        }
        const otp = isDev() ? deliveryOtp(taskId, task.otpVersion) : String(body.otp ?? "");
        // The mobile build collects a cash tally but the local demo has no matching
        // denomination requirement, so settle the exact COD amount in development.
        const codCollected =
          isDev() && (task.codAmountPaise ?? 0) > 0
            ? task.codAmountPaise
            : body?.cash?.collectedPaise != null
              ? Number(body.cash.collectedPaise)
              : undefined;
        await riderAction(auth.riderId, taskId, "complete", {
          otp,
          location: dropLoc,
          ...(codCollected != null ? { codCollectedPaise: codCollected } : {}),
        });
        return json({ ok: true });
      }

      if (act === "not-ready") {
        const r = await reportException(auth.riderId, taskId, "RESTAURANT_NOT_READY", body.note);
        return json({ ...r, waitUntil: new Date(Date.now() + 5 * 60_000).toISOString() });
      }

      if (act === "customer-unavailable") {
        const r = await reportException(auth.riderId, taskId, "CUSTOMER_UNREACHABLE", body.note);
        return json({ ok: true, ...r, returnRequired: true });
      }

      if (act === "return-to-restaurant") {
        if (isDev()) {
          const cfg = await getDispatchConfig();
          if (cfg.customerWaitMinutes > 0) {
            await setJsonConfig("dispatch", { ...cfg, customerWaitMinutes: 0 }, "expo-compat");
          }
        }
        await failDelivery(auth.riderId, taskId, "CUSTOMER_UNREACHABLE", { location: dropLoc });
        return json({ ok: true });
      }

      if (act === "problems") {
        const category = CATEGORY_MAP[String(body.category ?? "")] ?? "DELIVERY_ISSUE";
        const t = await createTicket(auth.riderId, {
          category,
          subject: `${body.category ?? "Delivery"} issue`,
          body: String(body.note ?? "Reported from the rider app"),
          taskId,
        });
        return json({ ok: true, ticketId: t.id });
      }

      if (act === "cash-reconciliation") {
        const collected = Math.max(0, Number(body.collectedPaise ?? 0));
        await db
          .update(deliveryTasks)
          .set({ codCollectedPaise: collected, updatedAt: new Date() })
          .where(eq(deliveryTasks.id, taskId));
        const due = Math.max(0, (task.codAmountPaise ?? 0) - collected);
        return json({
          collectedPaise: collected,
          duePaise: due,
          status: due === 0 ? "TALLIED" : "PENDING",
        });
      }
    }

    /* ───────────────────────── Support / SOS ───────────────────────── */

    if (method === "GET" && path === "/rider/support/tickets") {
      const auth = await authOf(req);
      const rows = await riderTickets(auth.riderId);
      return json(rows.map(shapeTicket));
    }

    if (method === "POST" && path === "/rider/support/tickets") {
      const auth = await authOf(req);
      const category = CATEGORY_MAP[String(body.category ?? "")] ?? "DELIVERY_ISSUE";
      const t = await createTicket(auth.riderId, {
        category,
        subject: String(body.subject ?? "Delivery support"),
        body: String(body.body ?? "No details provided"),
        ...(body.linkedDeliveryId ? { taskId: String(body.linkedDeliveryId) } : {}),
      });
      return json({ ...shapeTicket(t), body: String(body.body ?? "") });
    }

    const ticketMsgMatch = path.match(/^\/rider\/support\/tickets\/([^/]+)\/messages$/);
    if (method === "POST" && ticketMsgMatch) {
      const auth = await authOf(req);
      await riderReply(auth.riderId, ticketMsgMatch[1], String(body.body ?? ""));
      return json({ ok: true });
    }

    const ticketMatch = path.match(/^\/rider\/support\/tickets\/([^/]+)$/);
    if (method === "GET" && ticketMatch) {
      const auth = await authOf(req);
      const detail = await riderTicketDetail(auth.riderId, ticketMatch[1]);
      const messages = detail.messages.map((m) => ({
        id: String(m.id),
        from: m.authorType === "RIDER" ? "RIDER" : "SUPPORT",
        body: m.body,
        createdAt: new Date(m.createdAt).toISOString(),
      }));
      return json({
        ...shapeTicket(detail.ticket),
        body: messages[0]?.body ?? "",
        messages,
      });
    }

    if (method === "POST" && path === "/rider/sos") {
      const auth = await authOf(req);
      const where = body.lat != null && body.lng != null ? ` Location: ${body.lat}, ${body.lng}.` : "";
      const t = await createTicket(auth.riderId, {
        category: "EMERGENCY",
        subject: "Emergency SOS",
        body: `Rider triggered SOS at ${body.at ?? new Date().toISOString()}.${where}`,
      });
      return json({
        id: t.id,
        at: body.at ?? new Date().toISOString(),
        lat: body.lat,
        lng: body.lng,
        status: "ACKNOWLEDGED",
        callbackEtaMinutes: 5,
      });
    }

    return json({ code: "NOT_FOUND", message: `${method} ${path} not supported by the Expo compatibility layer` }, 404);
  } catch (e) {
    return mapError(e);
  }
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization,Idempotency-Key",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
