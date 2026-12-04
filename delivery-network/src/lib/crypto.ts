import crypto from "node:crypto";

export function requireSecret(name: string): string {
  const v = process.env[name];
  if (!v || v.length < 16) throw new Error(`Required secret ${name} is not configured`);
  return v;
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const hmacHex = (secret: string, data: string) => crypto.createHmac("sha256", secret).update(data).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

export function hashToken(token: string): string {
  return hmacHex(requireSecret("SESSION_PEPPER"), `tok:${token}`);
}

export function generateOtp(digits = 6): string {
  return String(crypto.randomInt(0, 10 ** digits)).padStart(digits, "0");
}

export function hashLoginOtp(phone: string, code: string): string {
  return hmacHex(requireSecret("SESSION_PEPPER"), `otp:${phone}:${code}`);
}

/**
 * Delivery-completion OTP: derived (HMAC) from task id + version so it never needs to be stored in plaintext.
 * The customer sees it through the Marketplace; the rider must type it. Verified server-side.
 */
export function deliveryOtp(taskId: string, version: number): string {
  const h = hmacHex(requireSecret("DELIVERY_OTP_SECRET"), `delivery-otp:${taskId}:${version}`);
  return String(parseInt(h.slice(0, 10), 16) % 1_000_000).padStart(6, "0");
}

export function verifyDeliveryOtp(taskId: string, version: number, input: string): boolean {
  if (!/^\d{6}$/.test(input)) return false;
  return safeEqual(deliveryOtp(taskId, version), input);
}

function key(): Buffer {
  return crypto.createHash("sha256").update(requireSecret("DATA_ENCRYPTION_KEY")).digest();
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${enc.toString("base64url")}`;
}

export function decrypt(payload: string): string {
  const [v, iv, tag, data] = payload.split(".");
  if (v !== "v1") throw new Error("Unsupported ciphertext version");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const calc = crypto.scryptSync(password, Buffer.from(salt, "base64url"), 64, { N: 16384, r: 8, p: 1 });
  return safeEqual(calc.toString("base64url"), hash);
}

/** Signed public tracking token (no OTP, no rider contact details are reachable through it). */
export function trackingToken(taskId: string): string {
  return `${taskId}.${hmacHex(requireSecret("TRACKING_LINK_SECRET"), `track:${taskId}`).slice(0, 32)}`;
}

export function parseTrackingToken(token: string): string | null {
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return safeEqual(trackingToken(id), `${id}.${sig}`) ? id : null;
}

export function normalisePhone(raw: string): string | null {
  const d = raw.replace(/[\s-]/g, "");
  const m = d.match(/^(?:\+91|91|0)?([6-9]\d{9})$/);
  return m ? `+91${m[1]}` : null;
}

export function maskPhone(p: string): string {
  return p.length > 4 ? `${p.slice(0, 3)}${"•".repeat(p.length - 7)}${p.slice(-4)}` : "••••";
}
