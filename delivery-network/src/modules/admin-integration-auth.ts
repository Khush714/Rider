import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminIntegrationNonces, adminUsers } from "@/db/schema";
import { E, rateLimit, type RouteOpts } from "@/lib/http";
import { hmacHex, requireSecret, safeEqual, verifyPassword, hashPassword } from "@/lib/crypto";
import type { AdminRole } from "@/lib/constants";
import { can, type AdminAuth } from "./auth";
import { ensureBaseline } from "./config";

export type AdminIntegrationAuth = AdminAuth & { integration: "MARKETPLACE_ADMIN" };
export type AdminIntegrationServiceAuth = { integration: "MARKETPLACE_ADMIN_SERVICE" };

const SKEW_SEC = 300;

function secret() {
  return requireSecret("MARKETPLACE_ADMIN_INTEGRATION_SECRET").trim();
}

function bodySha256(rawBody: string) {
  return require("node:crypto").createHash("sha256").update(rawBody).digest("hex");
}

function timingSafeHexEqual(a: string, b: string) {
  return /^[a-f0-9]+$/i.test(a) && /^[a-f0-9]+$/i.test(b) && safeEqual(a.toLowerCase(), b.toLowerCase());
}

export function expectedSignature(input: {
  secret: string;
  ts: string;
  method: string;
  path: string;
  adminId: string;
  nonce: string;
  bodyHash: string;
}) {
  return hmacHex(
    input.secret,
    `${input.ts}.${input.method.toUpperCase()}.${input.path}.${input.adminId}.${input.nonce}.${input.bodyHash}`,
  );
}

async function cleanupNonces() {
  await db.delete(adminIntegrationNonces).where(sql`${adminIntegrationNonces.expiresAt} < now()`);
}

async function consumeNonce(nonce: string, scope: string, tsSec: number) {
  await cleanupNonces().catch(() => {});
  const inserted = await db
    .insert(adminIntegrationNonces)
    .values({ nonce: `${scope}:${nonce}`, scope, expiresAt: new Date((tsSec + SKEW_SEC) * 1000) })
    .onConflictDoNothing()
    .returning({ id: adminIntegrationNonces.id });
  if (!inserted.length) throw E.unauthorized("Replay detected");
}

export async function verifySuperAdminCredentials(email: string, password: string, ip: string) {
  await ensureBaseline();
  rateLimit(`admin-integration-login:${ip}`, 10, 15 * 60_000);
  const normalizedEmail = email.trim().toLowerCase();
  const [u] = await db.select().from(adminUsers).where(eq(adminUsers.email, normalizedEmail)).limit(1);
  const fail = () => E.unauthorized("Invalid email or password");
  if (!u || !u.active) {
    hashPassword(password); // equalise timing
    throw fail();
  }
  if (u.lockedUntil && u.lockedUntil > new Date()) {
    throw new (require("@/lib/http").ApiError)(429, "ACCOUNT_LOCKED", "Too many failed attempts. Try again later.");
  }
  if (!verifyPassword(password, u.passwordHash)) {
    const failed = u.failedLogins + 1;
    await db
      .update(adminUsers)
      .set({ failedLogins: failed, lockedUntil: failed >= 5 ? new Date(Date.now() + 15 * 60_000) : null })
      .where(eq(adminUsers.id, u.id));
    throw fail();
  }
  if (u.role !== "SUPER_ADMIN") throw E.forbidden("Super admin access required", "SUPER_ADMIN_REQUIRED");
  await db.update(adminUsers).set({ failedLogins: 0, lockedUntil: null }).where(eq(adminUsers.id, u.id));
  return { adminId: u.id, email: u.email, name: u.name, role: u.role as AdminRole };
}

function readCommonSignedHeaders(req: Request & { nextUrl: URL; method: string; headers: Headers }, rawBody: string) {
  const sec = secret();
  const ts = req.headers.get("x-savour-admin-timestamp") ?? "";
  const sig = req.headers.get("x-savour-admin-signature") ?? "";
  const nonce = req.headers.get("x-savour-admin-nonce") ?? "";
  const bodyHash = (req.headers.get("x-savour-admin-body-sha256") ?? "").toLowerCase();
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > SKEW_SEC) throw E.unauthorized("Stale or missing timestamp");
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) throw E.unauthorized("Missing nonce");
  if (!/^[a-f0-9]{64}$/.test(bodyHash)) throw E.unauthorized("Missing body hash");
  const realHash = bodySha256(rawBody);
  if (!timingSafeHexEqual(realHash, bodyHash)) throw E.unauthorized("Invalid body hash");
  return { sec, ts, sig, nonce, bodyHash: realHash, tsSec: Number(ts) };
}

/** Service-level signature for credential verification (no adminId). */
export async function authenticateAdminIntegrationService(
  req: Request & { nextUrl: URL; method: string; headers: Headers },
  opts: RouteOpts,
  rawBody: string,
): Promise<AdminIntegrationServiceAuth> {
  if (opts.public) return { integration: "MARKETPLACE_ADMIN_SERVICE" };
  const { sec, ts, sig, nonce, bodyHash, tsSec } = readCommonSignedHeaders(req, rawBody);
  const expected = expectedSignature({ secret: sec, ts, method: req.method, path: req.nextUrl.pathname, adminId: "service", nonce, bodyHash });
  if (!sig || !safeEqual(expected, sig)) throw E.unauthorized("Invalid signature");
  await consumeNonce(nonce, "service", tsSec);
  rateLimit(`admin-integration:service:${req.nextUrl.pathname}`, 120, 60_000);
  return { integration: "MARKETPLACE_ADMIN_SERVICE" };
}

/** Admin-scoped signature. Every request verifies active SUPER_ADMIN. */
export async function authenticateAdminIntegration(
  req: Request & { nextUrl: URL; method: string; headers: Headers },
  opts: RouteOpts,
  rawBody: string,
): Promise<AdminIntegrationAuth> {
  if (opts.public) return null as unknown as AdminIntegrationAuth;
  const { sec, ts, sig, nonce, bodyHash, tsSec } = readCommonSignedHeaders(req, rawBody);
  const adminId = req.headers.get("x-savour-admin-id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(adminId)) throw E.unauthorized("Missing admin scope");

  const expected = expectedSignature({ secret: sec, ts, method: req.method, path: req.nextUrl.pathname, adminId, nonce, bodyHash });
  if (!sig || !safeEqual(expected, sig)) throw E.unauthorized("Invalid signature");

  await consumeNonce(nonce, adminId, tsSec);

  const [row] = await db.select({ u: adminUsers }).from(adminUsers).where(eq(adminUsers.id, adminId)).limit(1);
  if (!row || !row.u.active) throw E.unauthorized("Admin not authorized");
  if (row.u.role !== "SUPER_ADMIN") throw E.forbidden("Super admin access required", "SUPER_ADMIN_REQUIRED");

  const admin: AdminAuth = { adminId: row.u.id, email: row.u.email, name: row.u.name, role: row.u.role as AdminRole };
  if (opts.perm && !can(admin.role, opts.perm)) throw E.forbidden("Your role does not permit this action", "INSUFFICIENT_ROLE");
  return { ...admin, integration: "MARKETPLACE_ADMIN" };
}