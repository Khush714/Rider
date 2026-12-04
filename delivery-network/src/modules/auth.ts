import type { NextRequest } from "next/server";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminSessions, adminUsers, riderAvailability, riderOtps, riderSessions, riders } from "@/db/schema";
import { ApiError, E, rateLimit, type RouteOpts } from "@/lib/http";
import {
  generateOtp,
  hashLoginOtp,
  hashPassword,
  hashToken,
  hmacHex,
  normalisePhone,
  randomToken,
  requireSecret,
  safeEqual,
  verifyPassword,
} from "@/lib/crypto";
import type { AdminRole } from "@/lib/constants";
import { audit } from "./core";
import { ensureBaseline } from "./config";
import { sendSms } from "./sms";
import { attributeReferral } from "./rider-phase3";

/* ───────────────────────── Rider auth (phone + OTP, bearer sessions) ───────────────────────── */
const OTP_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 24 * 3600_000;

export async function requestRiderOtp(rawPhone: string, ip: string) {
  const phone = normalisePhone(rawPhone);
  if (!phone) throw E.unprocessable("INVALID_PHONE", "Enter a valid 10-digit Indian mobile number");
  rateLimit(`otp:ip:${ip}`, 10, 3600_000);
  const [{ n, oldest }] = await db
    .select({
      n: sql<number>`count(*)::int`,
      oldest: sql<Date | null>`min(${riderOtps.createdAt})`,
    })
    .from(riderOtps)
    .where(and(eq(riderOtps.phone, phone), gt(riderOtps.createdAt, new Date(Date.now() - 10 * 60_000))));
  if (n >= 3) {
    if (!oldest) throw new Error("OTP request count is missing its oldest timestamp");
    // node-postgres can return aggregate timestamps as strings rather than Date objects.
    const oldestAt = oldest instanceof Date ? oldest : new Date(String(oldest));
    const retryAfterSec = Math.max(1, Math.ceil((oldestAt.getTime() + 10 * 60_000 - Date.now()) / 1000));
    throw new ApiError(429, "OTP_RATE_LIMITED", "Too many OTP requests. Try again later.", { retryAfterSec }, {
      "Retry-After": String(retryAfterSec),
    });
  }
  const code = generateOtp(6);
  const sent = await sendSms(phone, code, "OTP"); // throws if no provider and not dev
  await db.insert(riderOtps).values({ phone, codeHash: hashLoginOtp(phone, code), expiresAt: new Date(Date.now() + OTP_TTL_MS), ip });
  return { phone, expiresInSec: OTP_TTL_MS / 1000, devCode: sent.devCode };
}

export async function verifyRiderOtp(rawPhone: string, code: string, deviceLabel: string | undefined, ip: string, referralCode?: string) {
  const phone = normalisePhone(rawPhone);
  if (!phone) throw E.unprocessable("INVALID_PHONE", "Invalid phone number");
  rateLimit(`otpverify:${phone}`, 12, 15 * 60_000);
  const [otp] = await db
    .select()
    .from(riderOtps)
    .where(and(eq(riderOtps.phone, phone), isNull(riderOtps.consumedAt), gt(riderOtps.expiresAt, new Date())))
    .orderBy(desc(riderOtps.createdAt))
    .limit(1);
  if (!otp) throw E.unprocessable("OTP_EXPIRED", "OTP expired or not requested. Request a new one.");
  if (otp.attempts >= 5) throw new ApiError(429, "OTP_LOCKED", "Too many incorrect attempts. Request a new OTP.");
  if (!safeEqual(otp.codeHash, hashLoginOtp(phone, code))) {
    await db.update(riderOtps).set({ attempts: sql`${riderOtps.attempts} + 1` }).where(eq(riderOtps.id, otp.id));
    throw E.unprocessable("OTP_INVALID", "Incorrect OTP");
  }

  await ensureBaseline();
  const token = randomToken(32);
  const result = await db.transaction(async (tx) => {
    const [lockedOtp] = await tx.select().from(riderOtps).where(eq(riderOtps.id, otp.id)).for("update").limit(1);
    if (!lockedOtp || lockedOtp.consumedAt) return { error: E.unprocessable("OTP_USED", "OTP already used") };
    if (lockedOtp.expiresAt <= new Date()) return { error: E.unprocessable("OTP_EXPIRED", "OTP expired or not requested. Request a new one.") };
    if (lockedOtp.attempts >= 5) return { error: new ApiError(429, "OTP_LOCKED", "Too many incorrect attempts. Request a new OTP.") };
    if (!safeEqual(lockedOtp.codeHash, hashLoginOtp(phone, code))) {
      await tx.update(riderOtps).set({ attempts: sql`${riderOtps.attempts} + 1` }).where(eq(riderOtps.id, lockedOtp.id));
      return { error: E.unprocessable("OTP_INVALID", "Incorrect OTP") };
    }

    await tx.update(riderOtps).set({ consumedAt: new Date() }).where(eq(riderOtps.id, lockedOtp.id));
    let [rider] = await tx.select().from(riders).where(eq(riders.phone, phone)).limit(1);
    let registeredNow = false;
    if (!rider) {
      [rider] = await tx.insert(riders).values({ phone }).onConflictDoNothing().returning();
      if (!rider) [rider] = await tx.select().from(riders).where(eq(riders.phone, phone)).limit(1);
      await tx.insert(riderAvailability).values({ riderId: rider.id }).onConflictDoNothing();
      registeredNow = true;
    }
    if (registeredNow && referralCode) await attributeReferral(tx, rider.id, referralCode);
    if (rider.onboardingStatus === "DEACTIVATED") {
      return { error: E.forbidden("This account has been deactivated", "ACCOUNT_DEACTIVATED") };
    }
    await tx.insert(riderSessions).values({
      riderId: rider.id,
      tokenHash: hashToken(token),
      deviceLabel: deviceLabel?.slice(0, 80) ?? null,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    await audit(tx, { actorType: "RIDER", actorId: rider.id, action: "rider.login", entityType: "rider", entityId: rider.id, ip });
    return { token, riderId: rider.id };
  });
  if ("error" in result) throw result.error;
  return result;
}

export type RiderAuth = { riderId: string; sessionId: string; rider: typeof riders.$inferSelect };

export async function authenticateRider(req: NextRequest, opts: RouteOpts): Promise<RiderAuth> {
  if (opts.public) return null as unknown as RiderAuth;
  return authenticateRiderToken((req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""), opts.perm === "approved");
}

export async function authenticateRiderToken(token: string, requireApproved: boolean): Promise<RiderAuth> {
  if (!token) throw E.unauthorized();
  const [row] = await db
    .select({ s: riderSessions, r: riders })
    .from(riderSessions)
    .innerJoin(riders, eq(riders.id, riderSessions.riderId))
    .where(and(eq(riderSessions.tokenHash, hashToken(token)), isNull(riderSessions.revokedAt), gt(riderSessions.expiresAt, new Date())))
    .limit(1);
  if (!row) throw E.unauthorized("Session expired. Please sign in again.");
  if (row.r.onboardingStatus === "DEACTIVATED") throw E.forbidden("Account deactivated", "ACCOUNT_DEACTIVATED");
  if (requireApproved && row.r.onboardingStatus !== "APPROVED") {
    throw E.forbidden(row.r.onboardingStatus === "SUSPENDED" ? "Account suspended" : "Account not approved yet", "ACCOUNT_NOT_APPROVED");
  }
  if (Date.now() - row.s.lastSeenAt.getTime() > 60_000) {
    await db.update(riderSessions).set({ lastSeenAt: new Date() }).where(eq(riderSessions.id, row.s.id));
  }
  return { riderId: row.r.id, sessionId: row.s.id, rider: row.r };
}

/* ───────────────────────── Admin auth (password + httpOnly cookie, RBAC) ───────────────────────── */
export const ADMIN_COOKIE = "savour_admin";

const PERMS: Record<AdminRole, string[]> = {
  SUPER_ADMIN: ["*"],
  OPS: ["riders.read", "riders.review", "docs.read", "deliveries.read", "deliveries.manage", "map.view", "incidents.manage", "config.read", "config.dispatch", "config.areas", "support.manage", "system.read", "audit.read"],
  FINANCE: ["riders.read", "finance.read", "finance.manage", "finance.approve", "config.read", "config.comp", "deliveries.read", "audit.read"],
  SUPPORT: ["riders.read", "deliveries.read", "support.manage", "incidents.manage", "config.read"],
};

export const can = (role: AdminRole, perm: string) => PERMS[role].includes("*") || PERMS[role].includes(perm);
export const permissionsFor = (role: AdminRole) => (PERMS[role].includes("*") ? ["*"] : PERMS[role]);

export type AdminAuth = { adminId: string; email: string; name: string; role: AdminRole };

export async function adminLogin(email: string, password: string, ip: string) {
  await ensureBaseline();
  rateLimit(`adminlogin:${ip}`, 10, 15 * 60_000);
  const [u] = await db.select().from(adminUsers).where(eq(adminUsers.email, email.toLowerCase())).limit(1);
  const fail = () => E.unauthorized("Invalid email or password");
  if (!u || !u.active) {
    hashPassword(password); // equalise timing
    throw fail();
  }
  if (u.lockedUntil && u.lockedUntil > new Date()) throw new ApiError(429, "ACCOUNT_LOCKED", "Too many failed attempts. Try again later.");
  if (!verifyPassword(password, u.passwordHash)) {
    const failed = u.failedLogins + 1;
    await db.update(adminUsers).set({ failedLogins: failed, lockedUntil: failed >= 5 ? new Date(Date.now() + 15 * 60_000) : null }).where(eq(adminUsers.id, u.id));
    await audit(db, { actorType: "ADMIN", actorId: u.id, action: "admin.login_failed", ip });
    throw fail();
  }
  await db.update(adminUsers).set({ failedLogins: 0, lockedUntil: null }).where(eq(adminUsers.id, u.id));
  const token = randomToken(32);
  await db.insert(adminSessions).values({ adminId: u.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 12 * 3600_000) });
  await audit(db, { actorType: "ADMIN", actorId: u.id, action: "admin.login", ip });
  return { token, admin: { id: u.id, email: u.email, name: u.name, role: u.role as AdminRole } };
}

export async function adminLogout(token: string) {
  await db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(token)));
}

export async function adminFromToken(token: string): Promise<AdminAuth | null> {
  const [row] = await db
    .select({ u: adminUsers })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.adminId))
    .where(and(eq(adminSessions.tokenHash, hashToken(token)), gt(adminSessions.expiresAt, new Date())))
    .limit(1);
  if (!row || !row.u.active) return null;
  return { adminId: row.u.id, email: row.u.email, name: row.u.name, role: row.u.role as AdminRole };
}

export async function authenticateAdmin(req: NextRequest, opts: RouteOpts): Promise<AdminAuth> {
  if (opts.public) return null as unknown as AdminAuth;
  const token = req.cookies.get(ADMIN_COOKIE)?.value;
  if (!token) throw E.unauthorized();
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (origin && host && new URL(origin).host !== host) throw E.forbidden("Cross-origin request blocked", "CSRF_BLOCKED");
  }
  const admin = await adminFromToken(token);
  if (!admin) throw E.unauthorized("Session expired");
  if (opts.perm && !can(admin.role, opts.perm)) throw E.forbidden("Your role does not permit this action", "INSUFFICIENT_ROLE");
  return admin;
}

/* ───────────────────────── Integration auth (HMAC-signed service calls) ───────────────────────── */
export type IntegrationAuth = { kind: "MARKETPLACE" | "MERCHANT"; restaurantId: string | null };

/**
 * Signature = HMAC-SHA256(secret, `${timestamp}.${METHOD}.${path}.${restaurantId}.${rawBody}`)
 * Headers: x-savour-timestamp (unix seconds, ±300s), x-savour-signature (hex), x-savour-restaurant-id (merchant only).
 */
export async function authenticateIntegration(req: NextRequest, opts: RouteOpts, rawBody: string): Promise<IntegrationAuth> {
  const kind = opts.perm === "merchant" ? "MERCHANT" : "MARKETPLACE";
  const secretName = kind === "MERCHANT" ? "MERCHANT_API_SECRET" : "MARKETPLACE_WEBHOOK_SECRET";
  if (!process.env[secretName]) throw E.unavailable("INTEGRATION_NOT_CONFIGURED", `${secretName} is not configured`);
  const ts = req.headers.get("x-savour-timestamp") ?? "";
  const sig = req.headers.get("x-savour-signature") ?? "";
  const restaurantId = req.headers.get("x-savour-restaurant-id");
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw E.unauthorized("Stale or missing timestamp");
  if (kind === "MERCHANT" && !restaurantId) throw E.unauthorized("Missing restaurant scope");
  const expected = hmacHex(requireSecret(secretName), `${ts}.${req.method}.${req.nextUrl.pathname}.${restaurantId ?? ""}.${rawBody}`);
  if (!sig || !safeEqual(expected, sig)) throw E.unauthorized("Invalid signature");
  rateLimit(`integration:${kind}:${restaurantId ?? "all"}`, 300, 60_000);
  return { kind, restaurantId: kind === "MERCHANT" ? restaurantId : null };
}
