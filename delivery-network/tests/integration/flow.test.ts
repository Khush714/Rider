import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { riderHandler } from "@/modules/api-rider";
import { adminHandler } from "@/modules/api-admin";
import { integrationHandler } from "@/modules/api-integration";
import { ensureBaseline } from "@/modules/config";
import { dispatchTask, expireOffers } from "@/modules/dispatch";
import { purgeExpired, processOutbound, processNotifications, markStaleRiders, detectDelays } from "@/modules/worker";
import { GET as publicTracking } from "@/app/api/tracking/[token]/route";
import { adminUsers } from "@/db/schema";
import { hashPassword } from "@/lib/crypto";
import { creditConfiguredIncentives } from "@/modules/rider-phase3";

/* ───────────── helpers ───────────── */
type Res = { status: number; data: any; error?: { code: string; message: string; details?: any } };
const BASE = "http://localhost";
let ipN = 10;
const ip = () => `10.0.0.${ipN++}`;

async function call(h: any, prefix: string, method: string, path: string, o: { body?: unknown; form?: FormData; token?: string; cookie?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  const url = `${BASE}/api/${prefix}/${path}`;
  const headers: Record<string, string> = { "x-forwarded-for": ip(), ...(o.headers ?? {}) };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.cookie) headers.cookie = o.cookie;
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { body = JSON.stringify(o.body); headers["content-type"] = "application/json"; }
  const req = new NextRequest(url, { method, headers, body });
  const res = await h(req, { params: Promise.resolve({ path: path.split("?")[0].split("/") }) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, data: json.data, error: json.error };
}
const rider = (token: string, method: string, path: string, body?: unknown) => call(riderHandler, "rider", method, path, { token, body });
let adminCookie = "";
const admin = (method: string, path: string, body?: unknown, cookie = adminCookie) => call(adminHandler, "admin", method, path, { cookie, body });

function signed(kind: "marketplace" | "merchant", method: string, path: string, body?: unknown, o: { restaurantId?: string; ts?: number; secret?: string } = {}) {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const full = `/api/integration/${path.split("?")[0]}`;
  const secret = o.secret ?? (kind === "merchant" ? process.env.MERCHANT_API_SECRET! : process.env.MARKETPLACE_WEBHOOK_SECRET!);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${method}.${full}.${o.restaurantId ?? ""}.${raw}`).digest("hex");
  return call(integrationHandler, "integration", method, path, { body, headers: { "x-savour-timestamp": ts, "x-savour-signature": sig, ...(o.restaurantId ? { "x-savour-restaurant-id": o.restaurantId } : {}) } });
}
const mp = (method: string, path: string, body?: unknown) => signed("marketplace", method, `marketplace/${path}`, body);
const merchant = (rid: string, method: string, path: string, body?: unknown) => signed("merchant", method, `merchant/${path}`, body, { restaurantId: rid });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const uid = () => crypto.randomBytes(4).toString("hex");
const phoneN = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const REST = { lat: 21.706, lng: 72.997 };
const DROP = { lat: 21.7150, lng: 73.0050 };
const near = (d = 0.0005) => ({ lat: REST.lat + d, lng: REST.lng + d, accuracy: 15 });

async function register(phone = phoneN()) {
  const r = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } });
  expect(r.status).toBe(200);
  expect(r.data.devCode).toMatch(/^\d{6}$/);
  const v = await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: r.data.devCode } });
  expect(v.status).toBe(200);
  return { token: v.data.token as string, phone, code: r.data.devCode as string };
}

async function submitProfile(token: string, reg = `GJ16AB${Math.floor(1000 + Math.random() * 8999)}`) {
  expect((await rider(token, "PUT", "profile", { fullName: "Test Rider " + uid(), address: "12 Station Road, Bharuch", city: "Bharuch", emergencyName: "Family", emergencyPhone: phoneN(), vehicleType: "SCOOTER", vehicleRegistration: reg })).status).toBe(200);
  expect((await rider(token, "PUT", "bank", { holder: "Test Rider", accountNumber: "123456789012", ifsc: "HDFC0001234" })).status).toBe(200);
  for (const kind of ["PROFILE_PHOTO", "AADHAAR", "PAN", "BANK_PROOF", "DRIVING_LICENSE", "VEHICLE_RC"]) {
    const fd = new FormData(); fd.append("kind", kind); fd.append("file", new File([PNG], "d.png", { type: "image/png" }));
    const r = await call(riderHandler, "rider", "POST", "documents", { token, form: fd });
    expect(r.status).toBe(201);
  }
  const training = await rider(token, "POST", "onboarding/training/complete", {
    address_privacy: 1, delivery_code: 1, location_privacy: 0, cash_collection: 0, safety_first: 1,
  });
  expect(training.status).toBe(200);
  const s = await rider(token, "POST", "onboarding/submit", { acceptTerms: true, locationConsent: true });
  expect(s.status).toBe(200);
  expect(s.data.onboardingStatus).toBe("PENDING_VERIFICATION");
}

let areaId = "";
async function approve(token: string) {
  const me = (await rider(token, "GET", "me")).data;
  const d = (await admin("GET", `riders/${me.id}`)).data;
  for (const doc of d.documents) expect((await admin("POST", `riders/${me.id}/documents/${doc.id}/review`, { status: "VERIFIED" })).status).toBe(200);
  const r = await admin("POST", `riders/${me.id}/review`, { action: "approve", serviceAreaId: areaId });
  expect(r.status).toBe(200);
  return me.id as string;
}

async function onlineRider(at = near(0.0003)) {
  const { token } = await register();
  await submitProfile(token);
  const id = await approve(token);
  const r = await rider(token, "POST", "availability", { status: "AVAILABLE", location: at });
  expect(r.status).toBe(200);
  return { token, id };
}

function req(orderId: string, o: Record<string, any> = {}) {
  return {
    eventId: `evt-${orderId}`, version: 1, marketplaceOrderId: orderId, orderRef: `SVR-${orderId.slice(-6).toUpperCase()}`,
    restaurant: { id: o.restaurantId ?? "rest-1", name: "Spice Route", address: "Dandia Bazaar, Bharuch", ...REST },
    dropoff: { address: "Flat 4B, Palm Residency, Maktampur Road", area: "Maktampur", ...DROP, customerName: "Anita Shah", customerPhone: "9825012345", instructions: "Ring bell twice" },
    preparationMinutes: 0, payment: { mode: "PREPAID", codAmountPaise: 0 }, customerDeliveryFeePaise: 4000, tipPaise: o.tipPaise ?? 0, itemCount: 2, autoDispatch: o.autoDispatch ?? true,
  };
}
const q = async (query: string) => (await db.execute(sql.raw(query))).rows as any[];

/* ───────────── suite ───────────── */
let A: { token: string; id: string }; let B: { token: string; id: string };
const oid = `ord-${uid()}`;
let taskId = "";

beforeAll(async () => {
  // Hard guard: this suite wipes its database. It must only ever run against the dedicated test DB.
  if (!/\/app_test(\?|$)/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run: DATABASE_URL is not the test database");
  await db.execute(sql`DO $$ DECLARE r record; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP EXECUTE 'TRUNCATE TABLE ' || quote_ident(r.tablename) || ' RESTART IDENTITY CASCADE'; END LOOP; END $$;`);
  await ensureBaseline();
  const l = await call(adminHandler, "admin", "POST", "auth/login", { body: { email: process.env.ADMIN_BOOTSTRAP_EMAIL, password: process.env.ADMIN_BOOTSTRAP_PASSWORD } });
  expect(l.status).toBe(200);
  // cookie is returned in headers; re-login via raw call to capture it
  const url = `${BASE}/api/admin/auth/login`;
  const res = await adminHandler(new NextRequest(url, { method: "POST", headers: { "x-forwarded-for": ip(), "content-type": "application/json" }, body: JSON.stringify({ email: process.env.ADMIN_BOOTSTRAP_EMAIL, password: process.env.ADMIN_BOOTSTRAP_PASSWORD }) }), { params: Promise.resolve({ path: ["auth", "login"] }) });
  adminCookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  expect(adminCookie).toContain("savour_admin=");
  const cfg = await admin("GET", "config");
  areaId = cfg.data.areas[0].id;
  expect(cfg.data.areas[0].city).toBe("Bharuch");
});

describe("rider registration, OTP and approval", () => {
  it("requires a passing, versioned safety training quiz", async () => {
    const { token } = await register();
    const course = await rider(token, "GET", "onboarding/training");
    expect(course.data.questions).toHaveLength(5);
    expect(JSON.stringify(course.data)).not.toContain("answer");
    const lesson = course.data.lessons[0];
    expect((await rider(token, "POST", "onboarding/training/progress", { lessonId: lesson.id })).status).toBe(200);
    expect((await rider(token, "GET", "onboarding/training")).data.completedLessons).toBe(1);
    expect((await rider(token, "POST", "onboarding/training/complete", {
      address_privacy: 0, delivery_code: 1, location_privacy: 0, cash_collection: 1, safety_first: 0,
    })).error?.code).toBe("TRAINING_RETRY_REQUIRED");
    const passed = await rider(token, "POST", "onboarding/training/complete", {
      address_privacy: 1, delivery_code: 1, location_privacy: 0, cash_collection: 0, safety_first: 1,
    });
    expect(passed.data).toMatchObject({ completed: true, score: 5, passScore: 4 });
    expect((await rider(token, "GET", "me")).data.training.completed).toBe(true);
  });

  it("rejects invalid, reused and expired OTPs; locks after repeated failures", async () => {
    const phone = phoneN();
    const r = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } });
    const wrong = r.data.devCode === "111111" ? "222222" : "111111";
    const bad = await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: wrong } });
    expect(bad.error?.code).toBe("OTP_INVALID");
    const ok = await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: r.data.devCode } });
    expect(ok.status).toBe(200);
    const reuse = await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: r.data.devCode } });
    expect(reuse.status).toBe(422); // consumed
    // expired
    const p2 = phoneN();
    const r2 = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone: p2 } });
    await db.execute(sql`UPDATE rider_otps SET expires_at = now() - interval '1 minute' WHERE phone = ${"+91" + p2}`);
    expect((await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone: p2, code: r2.data.devCode } })).error?.code).toBe("OTP_EXPIRED");
    // lockout after 5 wrong attempts
    const p3 = phoneN();
    const r3 = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone: p3 } });
    const w3 = r3.data.devCode === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone: p3, code: w3 } });
    expect((await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone: p3, code: r3.data.devCode } })).error?.code).toBe("OTP_LOCKED");
  });

  it("creates only one session when the same OTP is verified concurrently", async () => {
    const phone = phoneN();
    const requested = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } });
    const attempts = await Promise.all([
      call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: requested.data.devCode } }),
      call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: requested.data.devCode } }),
    ]);

    expect(attempts.filter((attempt) => attempt.status === 200)).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === 422)).toHaveLength(1);
  });

  it("limits OTP requests per phone", async () => {
    const phone = phoneN();
    for (let i = 0; i < 3; i++) expect((await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } })).status).toBe(200);
    const limited = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } });
    expect(limited.error?.code).toBe("OTP_RATE_LIMITED");
    expect(limited.error?.details.retryAfterSec).toBeGreaterThan(0);
  });

  it("blocks online/dispatch endpoints before approval, and incomplete submissions", async () => {
    const { token } = await register();
    expect((await rider(token, "POST", "availability", { status: "AVAILABLE", location: near() })).error?.code).toBe("ACCOUNT_NOT_APPROVED");
    expect((await rider(token, "POST", "location", { points: [near()] })).status).toBe(403);
    const s = await rider(token, "POST", "onboarding/submit", { acceptTerms: true, locationConsent: true });
    expect(s.error?.code).toBe("ONBOARDING_INCOMPLETE");
    expect((await rider(token, "POST", "onboarding/submit", { acceptTerms: false, locationConsent: true })).error?.code).toBe("TERMS_REQUIRED");
  });

  it("rejects non-image uploads and never exposes storage keys or full bank numbers", async () => {
    const { token } = await register();
    const fd = new FormData(); fd.append("kind", "AADHAAR"); fd.append("file", new File([Buffer.from("<script>alert(1)</script>")], "x.png", { type: "image/png" }));
    expect((await call(riderHandler, "rider", "POST", "documents", { token, form: fd })).error?.code).toBe("UNSUPPORTED_FILE");
    await submitProfile(token);
    const me = (await rider(token, "GET", "me")).data;
    const text = JSON.stringify(me);
    expect(text).not.toContain("123456789012");
    expect(text).not.toContain("storageKey");
    expect(me.bank.last4).toBe("9012");
  });

  it("requires every document to be verified before approval, then approves", async () => {
    const { token } = await register();
    await submitProfile(token);
    const me = (await rider(token, "GET", "me")).data;
    const early = await admin("POST", `riders/${me.id}/review`, { action: "approve", serviceAreaId: areaId });
    expect(early.error?.code).toBe("DOCUMENTS_NOT_VERIFIED");
    await approve(token);
    expect((await rider(token, "GET", "me")).data.onboardingStatus).toBe("APPROVED");
  });

  it("serializes concurrent KYC decisions so approval and rejection cannot both succeed", async () => {
    const { token } = await register();
    await submitProfile(token);
    const me = (await rider(token, "GET", "me")).data;
    const detail = await admin("GET", `riders/${me.id}`);
    for (const doc of detail.data.documents) {
      expect((await admin("POST", `riders/${me.id}/documents/${doc.id}/review`, { status: "VERIFIED" })).status).toBe(200);
    }

    const decisions = await Promise.all([
      admin("POST", `riders/${me.id}/review`, { action: "approve", serviceAreaId: areaId }),
      admin("POST", `riders/${me.id}/review`, { action: "reject", reason: "KYC test rejection" }),
    ]);
    expect(decisions.filter((decision) => decision.status === 200)).toHaveLength(1);
    expect(decisions.filter((decision) => decision.error?.code === "INVALID_TRANSITION")).toHaveLength(1);
    expect(["APPROVED", "REJECTED"]).toContain((await admin("GET", `riders/${me.id}`)).data.rider.onboardingStatus);
  });
});

describe("availability & GPS privacy", () => {
  it("requires fresh in-area location to go online; offline riders are not tracked", async () => {
    const { token } = await register(); await submitProfile(token); await approve(token);
    expect((await rider(token, "POST", "availability", { status: "AVAILABLE" })).error?.code).toBe("LOCATION_REQUIRED");
    expect((await rider(token, "POST", "availability", { status: "AVAILABLE", location: { lat: 19.07, lng: 72.87, accuracy: 10 } })).error?.code).toBe("OUTSIDE_SERVICE_AREA");
    expect((await rider(token, "POST", "availability", { status: "AVAILABLE", location: { ...near(), accuracy: 900 } })).error?.code).toBe("GPS_TOO_INACCURATE");
    expect((await rider(token, "POST", "availability", { status: "AVAILABLE", location: near() })).data.status).toBe("AVAILABLE");
    expect((await rider(token, "POST", "availability", { status: "OFFLINE" })).data.status).toBe("OFFLINE");
    const off = await rider(token, "POST", "location", { points: [near()] });
    expect(off.data.accepted).toBe(0);
    expect(off.data.rejected[0].reason).toMatch(/OFFLINE/);
    const me = (await rider(token, "GET", "me")).data;
    expect((await q(`SELECT 1 FROM rider_current_location WHERE rider_id='${me.id}'`)).length).toBe(0);
  });

  it("rejects implausible GPS jumps, future timestamps and cannot self-assign active statuses", async () => {
    const r = await onlineRider();
    const jump = await rider(r.token, "POST", "location", { points: [{ lat: 21.9, lng: 73.2, accuracy: 10, recordedAt: new Date(Date.now() + 1000).toISOString() }] });
    expect(jump.data.accepted).toBe(0);
    const future = await rider(r.token, "POST", "location", { points: [{ ...near(), recordedAt: new Date(Date.now() + 3600_000).toISOString() }] });
    expect(future.data.rejected[0].reason).toBe("TIMESTAMP_IN_FUTURE");
    expect((await rider(r.token, "POST", "availability", { status: "DELIVERING", location: near() })).error?.code).toBe("INVALID_TRANSITION");
    expect((await rider(r.token, "POST", "availability", { status: "OFFLINE" })).data.status).toBe("OFFLINE");
  });

  it("purges GPS history past retention", async () => {
    const r = await onlineRider();
    await rider(r.token, "POST", "location", { points: [near(0.0002)] });
    await db.execute(sql`UPDATE rider_locations SET received_at = now() - interval '40 days' WHERE rider_id = ${r.id}::uuid`);
    await purgeExpired();
    expect((await q(`SELECT 1 FROM rider_locations WHERE rider_id='${r.id}' AND received_at < now() - interval '30 days'`)).length).toBe(0);
    await rider(r.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("accepts a native background-geolocation Location object while online", async () => {
    const r = await onlineRider();
    const point = near(0.00031);
    const native = await rider(r.token, "POST", "location", {
      latitude: point.lat,
      longitude: point.lng,
      accuracy: point.accuracy,
      time: Date.now(),
      source: "native",
    });
    expect(native.data.accepted).toBe(1);
    try {
      expect((await q(`SELECT 1 FROM rider_locations WHERE rider_id='${r.id}' AND lat=${point.lat}`)).length).toBe(1);
    } finally {
      await rider(r.token, "POST", "availability", { status: "OFFLINE" });
    }
  });
});

describe("native Android push token registration", () => {
  it("stores, upserts, authorises and removes FCM device tokens", async () => {
    const { token } = await register();
    const fcm = `fcm-test-${uid()}-abcdefghijklmnop`;
    expect((await call(riderHandler, "rider", "POST", "push/token", { body: { token: fcm } })).status).toBe(401);
    expect((await rider(token, "POST", "push/token", { token: fcm, platform: "ANDROID", deviceLabel: "Pixel" })).status).toBe(200);
    expect((await rider(token, "POST", "push/token", { token: fcm, platform: "ANDROID", deviceLabel: "Pixel 2" })).status).toBe(200);
    const rows = await q(`SELECT token, platform, device_label, failure_count FROM rider_push_tokens WHERE token='${fcm}'`);
    expect(rows.length).toBe(1);
    expect(rows[0].platform).toBe("ANDROID");
    expect(rows[0].device_label).toBe("Pixel 2");
    expect((await rider(token, "DELETE", "push/token", { token: fcm })).status).toBe(200);
    expect((await q(`SELECT 1 FROM rider_push_tokens WHERE token='${fcm}'`)).length).toBe(0);
  });
});

describe("marketplace integration contract", () => {
  it("rejects unsigned, tampered, stale and cross-secret requests", async () => {
    const body = req(`ord-sec-${uid()}`);
    expect((await call(integrationHandler, "integration", "POST", "marketplace/deliveries", { body })).status).toBe(401);
    expect((await signed("marketplace", "POST", "marketplace/deliveries", body, { secret: "wrong-secret-wrong-secret" })).status).toBe(401);
    expect((await signed("marketplace", "POST", "marketplace/deliveries", body, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await signed("marketplace", "POST", "marketplace/deliveries", body, { secret: process.env.MERCHANT_API_SECRET })).status).toBe(401);
    expect((await signed("merchant", "GET", "merchant/deliveries", undefined, { restaurantId: "rest-1", secret: process.env.MARKETPLACE_WEBHOOK_SECRET })).status).toBe(401);
  });

  it("validates input and refuses out-of-area deliveries", async () => {
    expect((await mp("POST", "deliveries", { ...req(`ord-v-${uid()}`), version: 2 })).error?.code).toBe("VALIDATION_ERROR");
    const out = req(`ord-o-${uid()}`); out.dropoff = { ...out.dropoff, lat: 19.07, lng: 72.87 };
    expect((await mp("POST", "deliveries", out)).error?.code).toBe("DROPOFF_OUTSIDE_SERVICE_AREA");
    const elig = await mp("GET", `eligibility?lat=${REST.lat}&lng=${REST.lng}&dropLat=${DROP.lat}&dropLng=${DROP.lng}`);
    expect(elig.data.eligible).toBe(true);
  });
});

describe("full delivery journey", () => {
  it("setup: two approved riders online", async () => {
    A = await onlineRider(near(0.0003));
    B = await onlineRider({ lat: REST.lat + 0.012, lng: REST.lng + 0.012, accuracy: 15 });
  });

  it("creates a delivery task idempotently and dispatches to the best rider only", async () => {
    const c = await mp("POST", "deliveries", req(oid));
    expect(c.status).toBe(201);
    taskId = c.data.deliveryTaskId;
    expect(c.data.customerStatus).toBe("FINDING_RIDER");
    const again = await mp("POST", "deliveries", req(oid));
    expect(again.status).toBe(200);
    expect(again.data.replayed).toBe(true);
    expect(again.data.deliveryTaskId).toBe(taskId);
    expect((await q(`SELECT 1 FROM delivery_tasks WHERE marketplace_order_id='${oid}'`)).length).toBe(1);
    const ha = (await rider(A.token, "GET", "home")).data;
    const hb = (await rider(B.token, "GET", "home")).data;
    expect(ha.current.offer).toBeTruthy();
    expect(hb.current.offer).toBeNull();
  });

  it("offer exposes no customer PII or customer address", async () => {
    const offer = (await rider(A.token, "GET", "offers/current")).data;
    const text = JSON.stringify(offer);
    expect(text).not.toMatch(/Anita|9825012345|Palm Residency|Ring bell/);
    expect(offer.dropArea).toBe("Maktampur");
    expect(offer.estCompensationPaise).toBeGreaterThan(0);
  });

  it("other riders cannot accept or see someone else's offer", async () => {
    const offer = (await rider(A.token, "GET", "offers/current")).data;
    const r = await rider(B.token, "POST", `offers/${offer.assignmentId}/accept`);
    expect(r.status).toBe(404);
    expect((await rider(B.token, "POST", `deliveries/${taskId}/arrive`, { location: near() })).status).toBe(404);
  });

  it("accepts exactly once even under concurrent requests", async () => {
    const offer = (await rider(A.token, "GET", "offers/current")).data;
    const rs = await Promise.all([1, 2, 3, 4].map(() => rider(A.token, "POST", `offers/${offer.assignmentId}/accept`)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((await q(`SELECT 1 FROM delivery_assignments WHERE task_id='${taskId}' AND status='ACCEPTED'`)).length).toBe(1);
    expect((await q(`SELECT status FROM delivery_tasks WHERE id='${taskId}'`))[0].status).toBe("ASSIGNED");
    expect((await rider(A.token, "GET", "home")).data.availability.status).toBe("ASSIGNED");
  });

  it("database prevents two live owners for one task", async () => {
    await expect(db.execute(sql`INSERT INTO delivery_assignments (task_id, rider_id, status, expires_at) VALUES (${taskId}::uuid, ${B.id}::uuid, 'OFFERED', now() + interval '1 minute')`)).rejects.toThrow();
  });

  it("hides the customer's address and phone until pickup", async () => {
    const t = (await rider(A.token, "GET", "deliveries/active")).data;
    expect(t.drop.revealed).toBe(false);
    expect(JSON.stringify(t)).not.toMatch(/Anita|Palm Residency|9825012345/);
    expect((await rider(A.token, "GET", `deliveries/${taskId}/contact`)).error?.code).toBe("CONTACT_LOCKED");
  });

  it("going offline mid-delivery does not abandon it", async () => {
    const r = await rider(A.token, "POST", "availability", { status: "OFFLINE" });
    expect(r.data.pendingOffline).toBe(true);
    expect(r.data.status).toBe("ASSIGNED");
  });

  it("enforces lifecycle order and geofence with an audited exception path", async () => {
    expect((await rider(A.token, "POST", `deliveries/${taskId}/pickup`, { location: near(), orderCode: "0000" })).error?.code).toBe("INVALID_TRANSITION");
    expect((await rider(A.token, "POST", `deliveries/${taskId}/complete`, { otp: "123456" })).error?.code).toBe("INVALID_TRANSITION");
    expect((await rider(A.token, "POST", `deliveries/${taskId}/start-pickup`)).status).toBe(200);
    const far = await rider(A.token, "POST", `deliveries/${taskId}/arrive`, { location: { lat: 21.75, lng: 73.05, accuracy: 10 } });
    expect(far.error?.code).toBe("TOO_FAR");
    expect(far.error?.details.exceptionAllowed).toBe(true);
    expect((await rider(A.token, "POST", `deliveries/${taskId}/arrive`, {})).error?.code).toBe("LOCATION_REQUIRED");
    const ok = await rider(A.token, "POST", `deliveries/${taskId}/arrive`, { location: near() });
    expect(ok.status).toBe(200);
    expect(ok.data.status).toBe("AT_RESTAURANT");
  });

  it("restaurant isolation: another restaurant cannot read or mutate this delivery", async () => {
    expect((await merchant("rest-2", "GET", `deliveries/${oid}`)).status).toBe(404);
    expect((await merchant("rest-2", "POST", `deliveries/${oid}/ready`, {})).status).toBe(404);
    expect((await merchant("rest-2", "POST", `deliveries/${oid}/escalate`, { note: "hack" })).status).toBe(404);
    const own = await merchant("rest-1", "GET", `deliveries/${oid}`);
    expect(own.status).toBe(200);
    expect(own.data.rider.firstName).toBeTruthy();
    expect(JSON.stringify(own.data)).not.toMatch(/Anita|9825012345|"lat"/);
  });

  it("blocks pickup until the restaurant marks ready, and checks the order code", async () => {
    const r = await rider(A.token, "POST", `deliveries/${taskId}/pickup`, { location: near(), orderCode: "ZZZZ" });
    expect(r.error?.code).toBe("RESTAURANT_NOT_READY");
    expect((await merchant("rest-1", "POST", `deliveries/${oid}/ready`, {})).status).toBe(200);
    expect((await rider(A.token, "POST", `deliveries/${taskId}/pickup`, { location: near(), orderCode: "ZZZZ" })).error?.code).toBe("ORDER_CODE_MISMATCH");
    const code = `SVR-${oid.slice(-6).toUpperCase()}`.replace(/[^A-Z0-9]/g, "").slice(-4);
    const p = await rider(A.token, "POST", `deliveries/${taskId}/pickup`, { location: near(), orderCode: code });
    expect(p.status).toBe(200);
    expect(p.data.status).toBe("PICKED_UP");
    expect(p.data.drop.address).toMatch(/Palm Residency/);
  });

  it("customer tracking reflects real state; ETA only from fresh rider location", async () => {
    const t = await mp("GET", `deliveries/${oid}`);
    expect(t.data.customerStatus).toBe("PICKED_UP");
    expect(t.data.deliveryOtp).toMatch(/^\d{6}$/);
    expect(t.data.rider.firstName).toBeTruthy();
    expect(t.data.riderLocation).toBeTruthy();
    expect(t.data.eta.basis).toBe("rider_location_estimate");
    await db.execute(sql`UPDATE rider_current_location SET recorded_at = now() - interval '1 hour' WHERE rider_id = ${A.id}::uuid`);
    const stale = await mp("GET", `deliveries/${oid}`);
    expect(stale.data.trackingAvailable).toBe(false);
    expect(stale.data.eta).toBeNull();
    expect(stale.data.trackingMessage).toMatch(/unavailable/i);
    await rider(A.token, "POST", "location", { points: [near(0.0006)] });
  });

  it("completion fraud: wrong OTP, lockout, then refresh; wrong place needs exception", async () => {
    expect((await rider(A.token, "POST", `deliveries/${taskId}/start-delivery`)).status).toBe(200);
    const atDrop = { lat: DROP.lat, lng: DROP.lng, accuracy: 12 };
    const real = (await mp("GET", `deliveries/${oid}`)).data.deliveryOtp as string;
    const wrong = real === "000000" ? "000001" : "000000";
    const bad = await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: atDrop, otp: wrong });
    expect(bad.error?.code).toBe("OTP_INVALID");
    expect((await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: near(), otp: real })).error?.code).toBe("TOO_FAR");
    for (let i = 0; i < 4; i++) await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: atDrop, otp: wrong });
    expect((await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: atDrop, otp: real })).error?.code).toBe("OTP_LOCKED");
    const refreshed = await mp("POST", `deliveries/${oid}/otp/refresh`, {});
    const fresh = refreshed.data.deliveryOtp as string;
    expect(fresh).toMatch(/^\d{6}$/);
    expect((await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: atDrop, otp: real === fresh ? wrong : real })).error?.code).toMatch(/OTP_INVALID/);
    (globalThis as any).__otp = fresh;
  });

  it("OTP expires server-side", async () => {
    await db.execute(sql`UPDATE delivery_tasks SET otp_issued_at = now() - interval '2 days' WHERE id = ${taskId}::uuid`);
    const r = await rider(A.token, "POST", `deliveries/${taskId}/complete`, { location: { lat: DROP.lat, lng: DROP.lng, accuracy: 12 }, otp: (globalThis as any).__otp });
    expect(r.error?.code).toBe("OTP_EXPIRED");
    const t = (await mp("POST", `deliveries/${oid}/otp/refresh`, {})).data;
    (globalThis as any).__otp = t.deliveryOtp;
  });

  it("completes with the valid OTP, writes earnings once, frees the rider, and goes offline as requested", async () => {
    const body = { location: { lat: DROP.lat, lng: DROP.lng, accuracy: 12 }, otp: (globalThis as any).__otp };
    const done = await rider(A.token, "POST", `deliveries/${taskId}/complete`, body);
    expect(done.status).toBe(200);
    expect(done.data.status).toBe("DELIVERED");
    const again = await rider(A.token, "POST", `deliveries/${taskId}/complete`, body);
    expect(again.status).toBe(200); // idempotent replay
    const entries = await q(`SELECT kind, amount_paise::int AS amount FROM rider_earnings_ledger WHERE task_id='${taskId}'`);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries.some((e) => e.kind === "DELIVERY_BASE")).toBe(true);
    const total = entries.reduce((s, e) => s + e.amount, 0);
    expect(total).toBeGreaterThanOrEqual(3000);
    expect((await rider(A.token, "GET", "home")).data.availability.status).toBe("OFFLINE"); // pendingOffline honoured
    const tr = await mp("GET", `deliveries/${oid}`);
    expect(tr.data.customerStatus).toBe("DELIVERED");
    expect(tr.data.deliveryOtp).toBeUndefined();
  });

  it("outbox recorded ordered, versioned events for the Marketplace (queued until the URL is configured)", async () => {
    const ev = await q(`SELECT topic, version, status FROM outbound_events WHERE marketplace_order_id='${oid}' ORDER BY created_at, id`);
    const topics = ev.map((e) => e.topic);
    for (const t of ["delivery.accepted", "delivery.rider_assigned", "delivery.rider_arrived", "delivery.ready_for_pickup", "delivery.picked_up", "delivery.out_for_delivery", "delivery.completed"]) expect(topics).toContain(t);
    expect(ev.every((e) => e.version === 1)).toBe(true);
    delete process.env.MARKETPLACE_EVENT_URL;
    await processOutbound();
    expect((await q(`SELECT 1 FROM outbound_events WHERE marketplace_order_id='${oid}' AND status='PENDING'`)).length).toBeGreaterThan(0);
  });

  it("public tracking link works, is tamper-proof, and never leaks the OTP", async () => {
    const t = (await mp("GET", `deliveries/${oid}`)).data;
    const ok = await publicTracking(new NextRequest(`${BASE}/api/tracking/${t.trackingToken}`, { headers: { "x-forwarded-for": ip() } }), { params: Promise.resolve({ token: t.trackingToken }) });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(await ok.json())).not.toMatch(/deliveryOtp|9825012345|Palm Residency/);
    const bad = t.trackingToken.slice(0, -3) + "abc";
    expect((await publicTracking(new NextRequest(`${BASE}/api/tracking/${bad}`, { headers: { "x-forwarded-for": ip() } }), { params: Promise.resolve({ token: bad }) })).status).toBe(404);
  });
});

describe("earnings, ledger and payouts", () => {
  it("ledger is append-only (update and delete are blocked)", async () => {
    await expect(db.execute(sql`UPDATE rider_earnings_ledger SET amount_paise = 1`)).rejects.toThrow();
    await expect(db.execute(sql`DELETE FROM rider_earnings_ledger`)).rejects.toThrow();
    await expect(db.execute(sql`DELETE FROM delivery_audit_logs`)).rejects.toThrow();
  });

  it("duplicate earnings are impossible (idempotency key)", async () => {
    const [e] = await q(`SELECT * FROM rider_earnings_ledger WHERE task_id='${taskId}' LIMIT 1`);
    await expect(db.execute(sql`INSERT INTO rider_earnings_ledger (rider_id, task_id, kind, amount_paise, available_at, idempotency_key, description, created_by) VALUES (${e.rider_id}::uuid, ${taskId}::uuid, 'DELIVERY_BASE', 3000, now(), ${e.idempotency_key}, 'dup', 'test')`)).rejects.toThrow();
  });

  it("reconciles COD cash receipts without changing rider earnings and safely handles retries", async () => {
    await db.execute(sql`UPDATE delivery_tasks SET payment_mode = 'COD', cod_amount_paise = 3500, cod_collected_paise = 3500 WHERE id = ${taskId}::uuid`);
    const beforeEarnings = (await rider(A.token, "GET", "earnings")).data.balances;
    const riderCash = await rider(A.token, "GET", "cash");
    expect(riderCash.data).toMatchObject({ collectedPaise: 3500, handedOverPaise: 0, duePaise: 3500, codDeliveries: 1 });
    expect((await rider(B.token, "GET", "cash")).data.duePaise).toBe(0);
    expect((await admin("GET", "finance/cash")).data.totals.duePaise).toBe(3500);
    expect((await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 3501, reference: "CASH-REC-1" })).error?.code).toBe("CASH_AMOUNT_EXCEEDS_DUE");

    const first = await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 2000, reference: "CASH-REC-1" });
    expect(first.status).toBe(201);
    expect(first.data).toMatchObject({ amountPaise: 2000, replayed: false, duePaise: 1500 });
    const replay = await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 2000, reference: "CASH-REC-1" });
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({ id: first.data.id, replayed: true });
    expect((await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 1000, reference: "CASH-REC-1" })).error?.code).toBe("REFERENCE_REUSED");
    expect((await rider(A.token, "GET", "notifications")).data.some((n: any) => n.kind === "CASH_HANDOVER" && n.body.includes("CASH-REC-1"))).toBe(true);

    const rest = await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 1500, reference: "CASH-REC-2" });
    expect(rest.status).toBe(201);
    expect((await rider(A.token, "GET", "cash")).data.duePaise).toBe(0);
    expect((await admin("GET", "finance/cash")).data.totals.duePaise).toBe(0);
    expect((await rider(A.token, "GET", "earnings")).data.balances).toEqual(beforeEarnings);
  });

  it("enforces minimum payout, maker–checker adjustments, approval and bank-reference before PAID", async () => {
    const small = await rider(A.token, "POST", "payouts/request");
    expect(small.error?.code).toBe("BELOW_MINIMUM");
    // second admin (FINANCE) creates; SUPER_ADMIN approves
    await db.insert(adminUsers).values({ email: `fin-${uid()}@savour.test`, name: "Fin", role: "FINANCE", passwordHash: hashPassword("fin-pass-12345") }).onConflictDoNothing();
    const [fin] = await q(`SELECT email FROM admin_users WHERE role='FINANCE' LIMIT 1`);
    const res = await adminHandler(new NextRequest(`${BASE}/api/admin/auth/login`, { method: "POST", headers: { "x-forwarded-for": ip(), "content-type": "application/json" }, body: JSON.stringify({ email: fin.email, password: "fin-pass-12345" }) }), { params: Promise.resolve({ path: ["auth", "login"] }) });
    const finCookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const adj = await admin("POST", "finance/adjustments", { riderId: A.id, amountPaise: 20000, reason: "Onboarding bonus", kind: "BONUS" }, finCookie);
    expect(adj.status).toBe(201);
    expect((await admin("POST", `finance/adjustments/${adj.data.id}/approve`, {}, finCookie)).error?.code).toBe("SELF_APPROVAL");
    expect((await admin("POST", `finance/adjustments/${adj.data.id}/approve`, {})).status).toBe(200);
    const pr = await rider(A.token, "POST", "payouts/request");
    expect(pr.status).toBe(201);
    expect((await rider(A.token, "POST", "payouts/request")).error?.code).toBe("PAYOUT_OPEN");
    const pid = pr.data.id;
    expect((await admin("POST", `finance/payouts/${pid}/paid`, { payoutRef: "UTR123456789" })).error?.code).toBe("INVALID_STATE"); // not approved yet
    expect((await admin("POST", `finance/payouts/${pid}/approve`, {})).status).toBe(200);
    expect((await admin("POST", `finance/payouts/${pid}/paid`, { payoutRef: "x" })).status).toBe(400);
    expect((await admin("POST", `finance/payouts/${pid}/paid`, { payoutRef: "UTR123456789" })).status).toBe(200);
    const earn = (await rider(A.token, "GET", "earnings")).data.balances;
    expect(earn.payablePaise).toBe(0);
    expect(earn.paidPaise).toBe(pr.data.amountPaise);
    const hist = (await rider(A.token, "GET", "payouts")).data;
    expect(hist[0].status).toBe("PAID");
    expect((await admin("POST", `finance/payouts/${pid}/reconcile`, { statementRef: "STMT-1" })).status).toBe(200);
    const fs = (await admin("GET", "finance/summary")).data;
    expect(fs.reconciliation.balanced).toBe(true);
    // FINANCE cannot see the live map or dispatch
    expect((await admin("GET", "map", undefined, finCookie)).error?.code).toBe("INSUFFICIENT_ROLE");
    expect((await admin("POST", `deliveries/${taskId}/cancel`, { reason: "x y z" }, finCookie)).error?.code).toBe("INSUFFICIENT_ROLE");
  });

  it("uses idempotent provider submission and status confirmation before ledger payment", async () => {
    const adjustment = await admin("POST", "finance/adjustments", { riderId: A.id, amountPaise: 12000, reason: "Provider payout test bonus", kind: "BONUS" });
    expect(adjustment.status).toBe(201);
    expect((await admin("POST", `finance/adjustments/${adjustment.data.id}/approve`, {})).status).toBe(200);
    const request = await rider(A.token, "POST", "payouts/request");
    expect(request.status).toBe(201);
    const payoutId = request.data.id as string;
    expect((await admin("POST", `finance/payouts/${payoutId}/approve`, {})).status).toBe(200);

    const previousUrl = process.env.PAYOUT_PROVIDER_URL;
    const previousToken = process.env.PAYOUT_PROVIDER_TOKEN;
    process.env.PAYOUT_PROVIDER_URL = "https://payout-provider.test/api/payouts";
    process.env.PAYOUT_PROVIDER_TOKEN = "test-provider-token";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "PROCESSING", reference: "provider-ref-123" }), { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "SUCCEEDED", reference: "provider-ref-123" }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const submitted = await admin("POST", `finance/payouts/${payoutId}/provider`, {});
      expect(submitted.status).toBe(200);
      expect(submitted.data.status).toBe("PROCESSING");
      expect(String(fetchMock.mock.calls[0][0])).toBe("https://payout-provider.test/api/payouts");
      expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("idempotency-key")).toBe(payoutId);
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).amountPaise).toBe(request.data.amountPaise);

      const checked = await admin("POST", `finance/payouts/${payoutId}/provider`, {});
      expect(checked.status).toBe(200);
      expect(checked.data.status).toBe("PAID");
      expect(fetchMock.mock.calls[1][1]?.method).toBe("GET");
      expect(new URL(String(fetchMock.mock.calls[1][0])).pathname).toBe(`/api/payouts/${payoutId}`);
      const [ledgerPayout] = await q(`SELECT amount_paise FROM rider_earnings_ledger WHERE idempotency_key='payout:${payoutId}'`);
      expect(Number(ledgerPayout.amount_paise)).toBe(-request.data.amountPaise);
      expect((await rider(A.token, "GET", "payouts")).data[0].status).toBe("PAID");
    } finally {
      vi.unstubAllGlobals();
      if (previousUrl === undefined) delete process.env.PAYOUT_PROVIDER_URL; else process.env.PAYOUT_PROVIDER_URL = previousUrl;
      if (previousToken === undefined) delete process.env.PAYOUT_PROVIDER_TOKEN; else process.env.PAYOUT_PROVIDER_TOKEN = previousToken;
    }
  });
});

describe("provider-neutral navigation", () => {
  it("reports routing and push setup accurately in operations health", async () => {
    const keys = ["ROUTING_API_URL", "FCM_PROJECT_ID", "FCM_CLIENT_EMAIL", "FCM_PRIVATE_KEY"] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      for (const key of keys) delete process.env[key];
      process.env.SAVOUR_ENV = "test";
      expect((await admin("GET", "system")).data.integrations).toMatchObject({ routing: false, push: false });

      process.env.ROUTING_API_URL = "https://routing.test/route/v1/driving";
      process.env.FCM_PROJECT_ID = "test-project";
      process.env.FCM_CLIENT_EMAIL = "push@test.invalid";
      process.env.FCM_PRIVATE_KEY = "test-key";
      expect((await admin("GET", "system")).data.integrations).toMatchObject({ routing: true, push: true });
    } finally {
      for (const key of keys) {
        const value = previous[key];
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it("returns parsed route geometry and step instructions and reports missing provider", async () => {
    const previousUrl = process.env.ROUTING_API_URL;
    const previousEnvironment = process.env.SAVOUR_ENV;
    process.env.ROUTING_API_URL = "https://routing.test/route/v1/driving";
    process.env.SAVOUR_ENV = "production";
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      code: "Ok",
      routes: [{
        distance: 1800, duration: 300, geometry: { coordinates: [[72.99, 21.70], [73.00, 21.71]] },
        legs: [{ steps: [
          { distance: 0, duration: 0, name: "", maneuver: { type: "depart", location: [72.99, 21.70] } },
          { distance: 1800, duration: 300, name: "Station Road", maneuver: { type: "turn", modifier: "right", location: [73.00, 21.71] } },
        ] }],
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const route = await rider(A.token, "GET", "navigation/directions?fromLat=21.7&fromLng=72.99&toLat=21.71&toLng=73");
      expect(route.status).toBe(200);
      expect(route.data.geometry).toEqual([[21.7, 72.99], [21.71, 73]]);
      expect(route.data.steps[0].instruction).toBe("Turn right onto Station Road");
      expect(fetchMock).toHaveBeenCalledOnce();

      delete process.env.ROUTING_API_URL;
      process.env.SAVOUR_ENV = "test";
      const unavailable = await rider(A.token, "GET", "navigation/directions?fromLat=21.7&fromLng=72.99&toLat=21.71&toLng=73");
      expect(unavailable.status).toBe(503);
      expect(unavailable.error?.code).toBe("ROUTING_NOT_CONFIGURED");
    } finally {
      vi.unstubAllGlobals();
      if (previousUrl === undefined) delete process.env.ROUTING_API_URL; else process.env.ROUTING_API_URL = previousUrl;
      if (previousEnvironment === undefined) delete process.env.SAVOUR_ENV; else process.env.SAVOUR_ENV = previousEnvironment;
    }
  });
});

describe("benefits registry and contextual support", () => {
  it("records verified program requests and links support tickets to deliveries", async () => {
    const created = await admin("POST", "benefits/programs", {
      name: `Demo rider cover ${uid()}`, kind: "INSURANCE", providerName: "Example partner",
      description: "Eligibility information is provided by Savour operations after partner confirmation.",
      eligibility: "Approved Savour riders", contactUrl: "https://benefits.example.test/terms", status: "ACTIVE",
    });
    expect(created.status).toBe(201);
    const benefitId = created.data.id as string;
    expect((await rider(A.token, "GET", "benefits")).data.some((item: any) => item.id === benefitId)).toBe(true);

    const requested = await rider(A.token, "POST", `benefits/${benefitId}/request`, { note: "Please share details" });
    expect(requested.status).toBe(201);
    expect((await rider(A.token, "POST", `benefits/${benefitId}/request`, {})).error?.code).toBe("BENEFIT_REQUEST_EXISTS");
    const queue = await admin("GET", "benefits/requests?status=REQUESTED");
    const row = queue.data.find((item: any) => item.id === requested.data.id);
    expect(row).toBeDefined();
    expect(row.phone).not.toMatch(/^\+?91\d{10}$/);
    expect((await admin("POST", `benefits/requests/${requested.data.id}`, { status: "CONTACTED", note: "Contacted rider" })).status).toBe(200);
    expect((await admin("POST", `benefits/requests/${requested.data.id}`, { status: "ENROLLED", note: "Enrollment details shared" })).status).toBe(200);
    expect((await admin("POST", `benefits/requests/${requested.data.id}`, { status: "CONTACTED" })).error?.code).toBe("BENEFIT_REQUEST_FINAL");

    const ticketKey = `ticket-${uid()}`;
    const ticket = await call(riderHandler, "rider", "POST", "support/tickets", { token: A.token, headers: { "idempotency-key": ticketKey }, body: {
      category: "DELIVERY_ISSUE", subject: "Help with this order", body: "Please review this delivery.", taskId,
    } });
    const duplicateTicket = await call(riderHandler, "rider", "POST", "support/tickets", { token: A.token, headers: { "idempotency-key": ticketKey }, body: {
      category: "DELIVERY_ISSUE", subject: "Help with this order", body: "Please review this delivery.", taskId,
    } });
    expect(ticket.status).toBe(201);
    expect(duplicateTicket.status).toBe(200);
    expect(duplicateTicket.data.id).toBe(ticket.data.id);
    const detail = await admin("GET", `support/tickets/${ticket.data.id}`);
    expect(detail.data.orderRef).toBeTruthy();
    expect(detail.data.riderName).toContain("Test Rider");
    const riderMessageKey = `reply-${uid()}`;
    const riderMessage = await call(riderHandler, "rider", "POST", `support/tickets/${ticket.data.id}/messages`, { token: A.token, headers: { "idempotency-key": riderMessageKey }, body: { body: "Adding a delivery detail." } });
    const riderMessageReplay = await call(riderHandler, "rider", "POST", `support/tickets/${ticket.data.id}/messages`, { token: A.token, headers: { "idempotency-key": riderMessageKey }, body: { body: "Adding a delivery detail." } });
    expect(riderMessage.status).toBe(200);
    expect(riderMessageReplay.data.replayed).toBe(true);
    const adminReplyKey = `reply-${uid()}`;
    const adminReply = () => call(adminHandler, "admin", "POST", `support/tickets/${ticket.data.id}/reply`, { cookie: adminCookie, headers: { "idempotency-key": adminReplyKey }, body: { body: "Reviewed and resolved", status: "RESOLVED" } });
    expect((await adminReply()).status).toBe(200);
    expect((await adminReply()).status).toBe(200);
    expect((await q(`SELECT count(*)::int AS n FROM rider_support_messages WHERE ticket_id='${ticket.data.id}' AND idempotency_key='${adminReplyKey}'`))[0].n).toBe(1);
    expect((await rider(A.token, "POST", `support/tickets/${ticket.data.id}/close`, {})).status).toBe(200);
    expect((await rider(A.token, "POST", `support/tickets/${ticket.data.id}/close`, {})).error?.code).toBe("TICKET_NOT_RESOLVED");
  });
});

describe("rider SOS, incentives, referral attribution and vehicle review", () => {
  it("links an idempotent SOS alert to a current delivery and exposes its location only in the ops queue", async () => {
    const created = await mp("POST", "deliveries", req(`ord-sos-${uid()}`, { autoDispatch: false }));
    const id = created.data.deliveryTaskId as string;
    await db.execute(sql`UPDATE delivery_tasks SET status='ASSIGNED', rider_id=${A.id}::uuid WHERE id=${id}::uuid`);
    const key = `sos-${uid()}`;
    const first = await call(riderHandler, "rider", "POST", "safety/sos", {
      token: A.token, headers: { "idempotency-key": key },
      body: { location: { lat: REST.lat, lng: REST.lng, accuracyM: 12, recordedAt: new Date().toISOString() } },
    });
    expect(first.status).toBe(201);
    expect(first.data.alert.taskId).toBe(id);
    expect(first.data.alert.lat).toBe(REST.lat);
    const replay = await call(riderHandler, "rider", "POST", "safety/sos", { token: A.token, headers: { "idempotency-key": key }, body: {} });
    expect(replay.status).toBe(200);
    expect(replay.data.alert.id).toBe(first.data.alert.id);
    const queue = await admin("GET", "safety/sos?status=OPEN");
    expect(queue.data.some((a: any) => a.id === first.data.alert.id && a.orderRef)).toBe(true);
    expect((await admin("POST", `safety/sos/${first.data.alert.id}`, { status: "ACKNOWLEDGED" })).status).toBe(200);
    expect((await admin("POST", `safety/sos/${first.data.alert.id}`, { status: "RESOLVED", resolution: "Operations called rider back" })).status).toBe(200);
    expect((await admin("GET", "safety/sos?status=RESOLVED")).data.find((a: any) => a.id === first.data.alert.id).resolution).toContain("called rider back");
    await db.execute(sql`UPDATE delivery_tasks SET status='CANCELLED', rider_id=NULL WHERE id=${id}::uuid`);
  });

  it("attributes a referral at first registration, records configured rewards once, and requires reviewed documents for vehicle changes", async () => {
    const share = await rider(A.token, "GET", "incentives");
    expect(share.data.referralCode).toBeTruthy();
    expect((await admin("PUT", "incentives/referral", { referralRewardPaise: 5500, referralDeliveriesToQualify: 1 })).status).toBe(200);
    const campaignKey = `campaign-${uid()}`;
    const campaignInput = {
      name: `Milestone ${uid()}`, description: "Complete one delivery in the configured campaign window.",
      deliveryTarget: 1, rewardPaise: 2400, startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(), active: true,
    };
    const campaign = await call(adminHandler, "admin", "POST", "incentives/campaigns", { cookie: adminCookie, headers: { "idempotency-key": campaignKey }, body: campaignInput });
    const campaignReplay = await call(adminHandler, "admin", "POST", "incentives/campaigns", { cookie: adminCookie, headers: { "idempotency-key": campaignKey }, body: campaignInput });
    expect(campaign.status).toBe(201);
    expect(campaignReplay.status).toBe(200);
    expect(campaignReplay.data.id).toBe(campaign.data.id);
    const conflictingCampaign = await call(adminHandler, "admin", "POST", "incentives/campaigns", {
      cookie: adminCookie, headers: { "idempotency-key": campaignKey }, body: { ...campaignInput, name: "Different campaign" },
    });
    expect(conflictingCampaign.status).toBe(409);

    const phone = phoneN();
    const otp = await call(riderHandler, "rider", "POST", "auth/request-otp", { body: { phone } });
    const registered = await call(riderHandler, "rider", "POST", "auth/verify-otp", { body: { phone, code: otp.data.devCode, referralCode: share.data.referralCode } });
    expect(registered.status).toBe(200);
    const referredToken = registered.data.token as string;
    const referredId = (await rider(referredToken, "GET", "me")).data.id as string;
    expect((await q(`SELECT 1 FROM rider_referrals WHERE referrer_id='${A.id}' AND referred_rider_id='${referredId}'`)).length).toBe(1);

    const delivered = await mp("POST", "deliveries", req(`ord-reward-${uid()}`, { autoDispatch: false }));
    const task = delivered.data.deliveryTaskId as string;
    await db.execute(sql`UPDATE delivery_tasks SET status='DELIVERED', rider_id=${referredId}::uuid, delivered_at=now() WHERE id=${task}::uuid`);
    await db.transaction((tx) => creditConfiguredIncentives(tx, referredId, new Date()));
    await db.transaction((tx) => creditConfiguredIncentives(tx, referredId, new Date()));
    const rewards = await q(`SELECT rider_id, amount_paise, idempotency_key FROM rider_earnings_ledger WHERE idempotency_key LIKE 'campaign:${campaign.data.id}:%' OR idempotency_key LIKE 'referral:%'`);
    expect(rewards.filter((r: any) => r.idempotency_key === `campaign:${campaign.data.id}:${referredId}`)).toHaveLength(1);
    expect(rewards.filter((r: any) => String(r.idempotency_key).startsWith("referral:"))).toHaveLength(2);
    expect(rewards.filter((r: any) => r.amount_paise === 5500 || Number(r.amount_paise) === 5500)).toHaveLength(2);

    const change = await rider(A.token, "POST", "profile/vehicle-changes", { vehicleType: "SCOOTER", vehicleRegistration: `GJ16AB${Math.floor(1000 + Math.random() * 8999)}` });
    expect(change.status).toBe(201);
    const details = await admin("GET", `riders/${A.id}`);
    const uploaded: any[] = [];
    for (const kind of ["DRIVING_LICENSE", "VEHICLE_RC"]) {
      const form = new FormData(); form.append("kind", kind); form.append("file", new File([PNG], `${kind}.png`, { type: "image/png" }));
      const uploadedDoc = await call(riderHandler, "rider", "POST", "documents", { token: A.token, form });
      expect(uploadedDoc.status).toBe(201);
      uploaded.push(uploadedDoc.data);
    }
    expect((await admin("POST", `riders/${A.id}/vehicle-changes/${change.data.id}/review`, { action: "APPROVED" })).error?.code).toBe("VEHICLE_DOCUMENTS_NOT_VERIFIED");
    for (const doc of uploaded) expect((await admin("POST", `riders/${A.id}/documents/${doc.id}/review`, { status: "VERIFIED" })).status).toBe(200);
    expect((await admin("POST", `riders/${A.id}/vehicle-changes/${change.data.id}/review`, { action: "APPROVED" })).status).toBe(200);
    expect((await rider(A.token, "GET", "me")).data.vehicleRegistration).toBe(change.data.vehicleRegistration);
    expect(details.data.trainingProgress).toBeDefined();
    expect((await rider(A.token, "GET", "performance")).data.periodDays).toBe(30);
  });
});

describe("failure paths: cancellation, reassignment, expiry, exceptions", () => {
  async function newTask(o: Record<string, any> = {}) {
    const id = `ord-${uid()}`;
    const r = await mp("POST", "deliveries", req(id, o));
    expect(r.status).toBe(201);
    return { id, taskId: r.data.deliveryTaskId as string };
  }
  async function acceptFor(token: string) {
    const offer = (await rider(token, "GET", "offers/current")).data;
    expect(offer).toBeTruthy();
    expect((await rider(token, "POST", `offers/${offer.assignmentId}/accept`)).status).toBe(200);
  }

  it("concurrent dispatch creates exactly one live offer", async () => {
    const R = await onlineRider(near(0.0002));
    const t = await newTask({ autoDispatch: false });
    await db.execute(sql`UPDATE delivery_tasks SET status='SEARCHING', next_dispatch_at = now(), search_started_at = now() WHERE id = ${t.taskId}::uuid`);
    await Promise.all(Array.from({ length: 6 }, () => dispatchTask(t.taskId, { force: true }).catch(() => undefined)));
    expect((await q(`SELECT 1 FROM delivery_assignments WHERE task_id='${t.taskId}' AND status IN ('OFFERED','ACCEPTED')`)).length).toBe(1);
    await mp("POST", `deliveries/${t.id}/cancel`, { reason: "test cleanup" });
    await rider(R.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("rejecting an offer reassigns to the next rider; rejecting rider is excluded", async () => {
    const R1 = await onlineRider(near(0.0002)); const R2 = await onlineRider(near(0.004));
    const t = await newTask();
    const o1 = (await rider(R1.token, "GET", "offers/current")).data;
    expect(o1).toBeTruthy();
    expect((await rider(R1.token, "POST", `offers/${o1.assignmentId}/reject`, { reason: "busy" })).data.status).toBe("REJECTED");
    expect((await rider(R2.token, "GET", "offers/current")).data).toBeTruthy();
    expect((await rider(R1.token, "GET", "offers/current")).data).toBeNull();
    expect((await rider(R1.token, "POST", `offers/${o1.assignmentId}/accept`)).error?.code).toBe("OFFER_NOT_ACTIVE");
    await acceptFor(R2.token);
    await mp("POST", `deliveries/${t.id}/cancel`, { reason: "test" });
    for (const r of [R1, R2]) await rider(r.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("expired offers cannot be accepted and are re-dispatched", async () => {
    const R1 = await onlineRider(near(0.0002)); const R2 = await onlineRider(near(0.005));
    const t = await newTask();
    const o = (await rider(R1.token, "GET", "offers/current")).data;
    await db.execute(sql`UPDATE delivery_assignments SET expires_at = now() - interval '5 seconds' WHERE id = ${o.assignmentId}::uuid`);
    expect((await rider(R1.token, "POST", `offers/${o.assignmentId}/accept`)).error?.code).toBe("OFFER_EXPIRED");
    await expireOffers();
    expect((await q(`SELECT status FROM delivery_assignments WHERE id='${o.assignmentId}'`))[0].status).toMatch(/EXPIRED/);
    expect((await rider(R2.token, "GET", "offers/current")).data).toBeTruthy();
    await mp("POST", `deliveries/${t.id}/cancel`, { reason: "test" });
    for (const r of [R1, R2]) await rider(r.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("rider cancels before pickup → task returns to the pool and goes to another rider", async () => {
    const R1 = await onlineRider(near(0.0002)); const R2 = await onlineRider(near(0.004));
    const t = await newTask();
    await acceptFor(R1.token);
    const c = await rider(R1.token, "POST", `deliveries/${t.taskId}/cancel`, { code: "RIDER_VEHICLE_ISSUE", note: "puncture" });
    expect(c.status).toBe(200);
    expect((await rider(R1.token, "GET", "home")).data.availability.status).toBe("TEMPORARILY_UNAVAILABLE");
    expect((await rider(R2.token, "GET", "offers/current")).data).toBeTruthy();
    expect((await q(`SELECT 1 FROM delivery_incidents WHERE task_id='${t.taskId}' AND kind='RIDER_CANCELLATION'`)).length).toBe(1);
    await acceptFor(R2.token);
    // marketplace cancel before pickup frees rider; after pickup it is refused
    await rider(R2.token, "POST", `deliveries/${t.taskId}/start-pickup`);
    await rider(R2.token, "POST", `deliveries/${t.taskId}/arrive`, { location: near() });
    await merchant("rest-1", "POST", `deliveries/${t.id}/ready`, {});
    const code = `SVR-${t.id.slice(-6).toUpperCase()}`.replace(/[^A-Z0-9]/g, "").slice(-4);
    expect((await rider(R2.token, "POST", `deliveries/${t.taskId}/pickup`, { location: near(), orderCode: code })).status).toBe(200);
    expect((await mp("POST", `deliveries/${t.id}/cancel`, { reason: "customer cancelled" })).error?.code).toBe("CANNOT_CANCEL_AFTER_PICKUP");
    expect((await rider(R2.token, "POST", `deliveries/${t.taskId}/cancel`, { code: "OTHER" })).error?.code).toBe("CANNOT_CANCEL");
    // admin force-complete is audited and requires justification
    expect((await admin("POST", `deliveries/${t.taskId}/force-complete`, { reason: "short" })).status).toBe(400);
    expect((await admin("POST", `deliveries/${t.taskId}/force-complete`, { reason: "Customer phone dead; verified by call with support" })).status).toBe(200);
    expect((await q(`SELECT completion_method FROM delivery_tasks WHERE id='${t.taskId}'`))[0].completion_method).toBe("ADMIN_EXCEPTION");
    expect((await q(`SELECT 1 FROM delivery_audit_logs WHERE action='delivery.force_completed' AND entity_id='${t.taskId}'`)).length).toBe(1);
    await rider(R2.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("admin manual dispatch respects constraints and is audited", async () => {
    const R1 = await onlineRider(near(0.0003));
    const t = await newTask({ autoDispatch: false });
    await db.execute(sql`UPDATE delivery_tasks SET status='UNASSIGNABLE' WHERE id = ${t.taskId}::uuid`);
    const el = (await admin("GET", `deliveries/${t.taskId}/eligible-riders`)).data;
    expect(el.eligible.map((x: any) => x.riderId)).toContain(R1.id);
    const off = await onlineRider(near(0.0003));
    await rider(off.token, "POST", "availability", { status: "OFFLINE" });
    expect((await admin("POST", `deliveries/${t.taskId}/assign`, { riderId: off.id, reason: "manual test" })).error?.code).toBe("INELIGIBLE_RIDER");
    expect((await admin("POST", `deliveries/${t.taskId}/assign`, { riderId: R1.id, reason: "manual test" })).status).toBe(200);
    expect((await rider(R1.token, "GET", "offers/current")).data).toBeTruthy();
    expect((await q(`SELECT 1 FROM delivery_audit_logs WHERE action='delivery.manual_dispatch' AND entity_id='${t.taskId}'`)).length).toBe(1);
    await admin("POST", `deliveries/${t.taskId}/cancel`, { reason: "test cleanup" });
    await rider(R1.token, "POST", "availability", { status: "OFFLINE" });
  });

  it("exceptions are recorded with escalation; customer-unreachable needs a wait before failing", async () => {
    const R1 = await onlineRider(near(0.0002));
    const t = await newTask();
    await acceptFor(R1.token);
    await rider(R1.token, "POST", `deliveries/${t.taskId}/start-pickup`);
    await rider(R1.token, "POST", `deliveries/${t.taskId}/arrive`, { location: near() });
    await merchant("rest-1", "POST", `deliveries/${t.id}/ready`, {});
    const code = `SVR-${t.id.slice(-6).toUpperCase()}`.replace(/[^A-Z0-9]/g, "").slice(-4);
    await rider(R1.token, "POST", `deliveries/${t.taskId}/pickup`, { location: near(), orderCode: code });
    await rider(R1.token, "POST", `deliveries/${t.taskId}/start-delivery`);
    const drop = { lat: DROP.lat, lng: DROP.lng, accuracy: 10 };
    expect((await rider(R1.token, "POST", `deliveries/${t.taskId}/fail`, { code: "CUSTOMER_UNREACHABLE", location: drop })).error?.code).toBe("EXCEPTION_REQUIRED");
    const ex = await rider(R1.token, "POST", `deliveries/${t.taskId}/exception`, { code: "CUSTOMER_UNREACHABLE", note: "no answer" });
    expect(ex.status).toBe(200);
    expect((await rider(R1.token, "POST", `deliveries/${t.taskId}/fail`, { code: "CUSTOMER_UNREACHABLE", location: drop })).error?.code).toBe("WAIT_REQUIRED");
    await db.execute(sql`UPDATE delivery_incidents SET created_at = now() - interval '20 minutes' WHERE task_id = ${t.taskId}::uuid AND kind='CUSTOMER_UNREACHABLE'`);
    expect((await rider(R1.token, "POST", `deliveries/${t.taskId}/fail`, { code: "CUSTOMER_UNREACHABLE", location: drop })).status).toBe(200);
    expect((await mp("GET", `deliveries/${t.id}`)).data.customerStatus).toBe("DELIVERY_FAILED");
    expect((await q(`SELECT 1 FROM outbound_events WHERE task_id='${t.taskId}' AND topic='delivery.failed'`)).length).toBe(1);
    const inc = await admin("GET", "incidents?status=ESCALATED");
    expect(inc.data.some((i: any) => i.taskId === t.taskId)).toBe(true);
    await rider(R1.token, "POST", "availability", { status: "OFFLINE" });
  });
});

describe("authorization & privilege boundaries", () => {
  it("unauthenticated and cross-realm access is rejected", async () => {
    expect((await call(riderHandler, "rider", "GET", "home")).status).toBe(401);
    expect((await call(adminHandler, "admin", "GET", "dashboard")).status).toBe(401);
    expect((await call(adminHandler, "admin", "GET", "riders", { token: A.token })).status).toBe(401); // rider bearer is not an admin session
    expect((await call(riderHandler, "rider", "GET", "home", { cookie: adminCookie })).status).toBe(401); // admin cookie is not a rider session
    expect((await call(riderHandler, "rider", "GET", "home", { token: "garbage" })).status).toBe(401);
  });

  it("riders cannot reach admin functionality or other riders' data", async () => {
    expect((await rider(A.token, "GET", "riders")).status).toBe(404);
    expect((await rider(A.token, "POST", "finance/payouts/x/paid", { payoutRef: "x" })).status).toBe(404);
    const tk = await rider(B.token, "POST", "support/tickets", { category: "PAYMENT_ISSUE", subject: "Where is my money", body: "Please check" });
    expect(tk.status).toBe(201);
    expect((await rider(A.token, "GET", `support/tickets/${tk.data.id}`)).status).toBe(404);
    expect((await rider(A.token, "POST", `support/tickets/${tk.data.id}/messages`, { body: "intruder" })).status).toBe(404);
    expect((await rider(A.token, "POST", "support/tickets", { category: "GPS_ISSUE", subject: "mine", body: "x1x", taskId: taskId })).status).toBe(201);
    const other = (await rider(B.token, "POST", "support/tickets", { category: "GPS_ISSUE", subject: "foreign task", body: "x1x", taskId: taskId }));
    expect(other.status).toBe(404); // task belongs to rider A
    const led = (await rider(B.token, "GET", "ledger")).data as any[];
    expect(led.every((l) => !String(l.description).includes("Onboarding bonus"))).toBe(true);
  });

  it("rider responses never contain admin-only or other riders' sensitive fields", async () => {
    const txt = JSON.stringify((await rider(B.token, "GET", "home")).data);
    expect(txt).not.toMatch(/passwordHash|tokenHash|storage_key|storageKey|bankAccountEnc|scoreDetail/);
  });

  it("role-based access: SUPPORT cannot touch finance or dispatch; unknown routes 404; wrong method 405", async () => {
    await db.insert(adminUsers).values({ email: `sup-${uid()}@savour.test`, name: "Sup", role: "SUPPORT", passwordHash: hashPassword("sup-pass-12345") }).onConflictDoNothing();
    const [sup] = await q(`SELECT email FROM admin_users WHERE role='SUPPORT' LIMIT 1`);
    const res = await adminHandler(new NextRequest(`${BASE}/api/admin/auth/login`, { method: "POST", headers: { "x-forwarded-for": ip(), "content-type": "application/json" }, body: JSON.stringify({ email: sup.email, password: "sup-pass-12345" }) }), { params: Promise.resolve({ path: ["auth", "login"] }) });
    const c = (res.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await admin("GET", "finance/summary", undefined, c)).status).toBe(403);
    expect((await admin("GET", "finance/cash", undefined, c)).status).toBe(403);
    expect((await admin("POST", `finance/cash/${A.id}/reconcile`, { amountPaise: 1, reference: "SUP-TEST-1" }, c)).status).toBe(403);
    expect((await admin("GET", "map", undefined, c)).status).toBe(403);
    expect((await admin("POST", `riders/${A.id}/review`, { action: "suspend", reason: "x" }, c)).status).toBe(403);
    expect((await admin("GET", "support/tickets", undefined, c)).status).toBe(200);
    const d = (await admin("GET", `deliveries/${taskId}`, undefined, c)).data;
    expect(d.task.customerPhone).toContain("•"); // customer data masked for non-dispatch roles
    expect((await admin("GET", "nope")).status).toBe(404);
    expect((await admin("DELETE", "dashboard")).status).toBe(405);
  });

  it("admin CSRF: cross-origin mutating requests are blocked", async () => {
    const r = await call(adminHandler, "admin", "POST", `incidents/00000000-0000-0000-0000-000000000000`, { cookie: adminCookie, body: { status: "ACKNOWLEDGED" }, headers: { origin: "https://evil.example", host: "localhost" } });
    expect(r.error?.code).toBe("CSRF_BLOCKED");
  });

  it("suspension revokes sessions and blocks the rider immediately", async () => {
    const R = await onlineRider(near(0.0009));
    const r = await admin("POST", `riders/${R.id}/review`, { action: "suspend", reason: "Policy breach" });
    expect(r.status).toBe(200);
    expect((await rider(R.token, "GET", "home")).status).toBe(401);
    const login = await register((await q(`SELECT phone FROM delivery_riders WHERE id='${R.id}'`))[0].phone.slice(3));
    expect((await rider(login.token, "POST", "availability", { status: "AVAILABLE", location: near() })).error?.code).toBe("ACCOUNT_NOT_APPROVED");
  });

  it("dashboard reflects real backend state", async () => {
    const d = (await admin("GET", "dashboard")).data;
    expect(d.kpis.completed24h).toBeGreaterThanOrEqual(1);
    expect(d.performance.offers24h).toBeGreaterThan(0);
    const sys = (await admin("GET", "system")).data;
    expect(sys.integrations.marketplaceInbound).toBe(true);
    const list = (await admin("GET", "deliveries?status=DELIVERED")).data;
    expect(list.items.length).toBeGreaterThanOrEqual(1);
  });
});

describe("background worker jobs", () => {
  it("offers and accepts same-restaurant batches atomically; rejects the entire batch and exposes only aggregate analytics", async () => {
    const C = await onlineRider(near(0.0001));
    await db.execute(sql`UPDATE rider_availability SET status = 'OFFLINE' WHERE rider_id <> ${C.id}::uuid`);
    const createPendingPair = async (label: string) => {
      const first = await mp("POST", "deliveries", req(`ord-${label}-a-${uid()}`, { autoDispatch: false }));
      const second = await mp("POST", "deliveries", req(`ord-${label}-b-${uid()}`, { autoDispatch: false }));
      const ids = [first.data.deliveryTaskId, second.data.deliveryTaskId] as string[];
      await db.execute(sql`UPDATE delivery_tasks SET status='SEARCHING', next_dispatch_at=now(), search_started_at=now(), ready_confirmed_at=now() WHERE id IN (${ids[0]}::uuid, ${ids[1]}::uuid)`);
      return ids;
    };

    const rejectedIds = await createPendingPair("batch-reject");
    await dispatchTask(rejectedIds[0], { force: true });
    const rejectedOffer = (await rider(C.token, "GET", "offers/current")).data;
    expect(rejectedOffer.batchSize).toBe(2);
    expect(rejectedOffer.orders).toHaveLength(2);
    expect(rejectedOffer.addedRouteMinutes).toBeLessThanOrEqual(10);
    expect(rejectedOffer.estCompensationPaise).toBe(rejectedOffer.orders.reduce((sum: number, order: any) => sum + order.estCompensationPaise, 0));
    expect(JSON.stringify(rejectedOffer)).not.toMatch(/Anita|9825012345|Palm Residency|Ring bell/);
    const rejection = await rider(C.token, "POST", `offers/${rejectedOffer.assignmentId}/reject`, { reason: "busy" });
    expect(rejection.status).toBe(200);
    expect((await q(`SELECT status FROM delivery_tasks WHERE id IN ('${rejectedIds[0]}','${rejectedIds[1]}') ORDER BY status`)).map((row) => row.status)).toEqual(["SEARCHING", "SEARCHING"]);

    const acceptedIds = await createPendingPair("batch-accept");
    await dispatchTask(acceptedIds[0], { force: true });
    const offer = (await rider(C.token, "GET", "offers/current")).data;
    expect(offer.batchSize).toBe(2);
    const accepted = await rider(C.token, "POST", `offers/${offer.assignmentId}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.data.taskIds).toHaveLength(2);
    expect((await q(`SELECT status FROM delivery_tasks WHERE id IN ('${acceptedIds[0]}','${acceptedIds[1]}') AND status='ASSIGNED'`)).length).toBe(2);
    expect((await q(`SELECT id FROM delivery_assignments WHERE id='${offer.assignmentId}' AND status='ACCEPTED'`)).length).toBe(1);
    const active = (await rider(C.token, "GET", "deliveries/active")).data;
    expect(active.batchTasks).toHaveLength(2);
    expect(active.batchTasks.every((order: any) => order.estCompensationPaise !== null)).toBe(true);

    for (const id of acceptedIds) expect((await admin("POST", `deliveries/${id}/cancel`, { reason: "batch test cleanup" })).status).toBe(200);
    const forecast = (await admin("GET", "analytics/demand-forecast")).data;
    expect(forecast.areas.every((area: any) => ["HIGH", "MEDIUM", "LOW", "INSUFFICIENT_DATA"].includes(area.confidence))).toBe(true);
    const positioning = (await admin("GET", "analytics/rider-positioning")).data;
    expect(positioning.recommendationsOnly).toBe(true);
    expect(JSON.stringify(positioning)).not.toContain("riderId");
    expect((await admin("GET", "analytics/delivery-efficiency")).status).toBe(200);
  });

  it("stale riders go offline automatically; delays raise incidents; notification queue records unconfigured channels", async () => {
    const R = await onlineRider(near(0.0007));
    await db.execute(sql`UPDATE rider_availability SET last_seen_at = now() - interval '3 hours' WHERE rider_id = ${R.id}::uuid`);
    await markStaleRiders();
    expect((await rider(R.token, "GET", "home")).data.availability.status).toBe("OFFLINE");
    const oidL = `ord-late-${uid()}`;
    const c = await mp("POST", "deliveries", { ...req(oidL), autoDispatch: false });
    await db.execute(sql`UPDATE delivery_tasks SET created_at = now() - interval '3 hours' WHERE id = ${c.data.deliveryTaskId}::uuid`);
    await detectDelays();
    expect((await q(`SELECT 1 FROM delivery_incidents WHERE task_id='${c.data.deliveryTaskId}' AND kind='DELAYED'`)).length).toBe(1);
    await detectDelays(); // idempotent: no duplicate open incident
    expect((await q(`SELECT 1 FROM delivery_incidents WHERE task_id='${c.data.deliveryTaskId}' AND kind='DELAYED'`)).length).toBe(1);
    for (let i = 0; i < 6; i++) await processNotifications();
    expect((await q(`SELECT 1 FROM delivery_notifications WHERE channel='PUSH' AND status='PENDING'`)).length).toBe(0);
    expect((await q(`SELECT 1 FROM delivery_notifications WHERE channel='PUSH' AND status='NOT_CONFIGURED'`)).length).toBeGreaterThan(0);
    await admin("POST", `deliveries/${c.data.deliveryTaskId}/cancel`, { reason: "test cleanup" });
  });
});
