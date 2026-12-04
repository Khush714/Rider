import { and, eq, inArray, sql } from "drizzle-orm";
import { cert, getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import { db } from "@/db";
import { riderPushTokens } from "@/db/schema";
import { log } from "@/lib/http";
import { getJsonConfig } from "./config";

/**
 * FCM HTTP v1 sender. Credentials are supplied as a service-account JSON file path
 * or as individual env vars; no private key is ever returned to a rider response.
 */
let cachedApp: App | null = null;

function getFirebaseApp(): App | null {
  if (!pushConfigured()) return null;
  if (cachedApp) return cachedApp;
  cachedApp = getApps().length
    ? getApp()
    : initializeApp({
        credential: cert({
          projectId: process.env.FCM_PROJECT_ID!,
          clientEmail: process.env.FCM_CLIENT_EMAIL!,
          privateKey: (process.env.FCM_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
        }),
      });
  return cachedApp;
}

export function pushConfigured(): boolean {
  return !!(
    process.env.FCM_PROJECT_ID &&
    process.env.FCM_CLIENT_EMAIL &&
    process.env.FCM_PRIVATE_KEY
  );
}

async function pushEnabled(): Promise<boolean> {
  const value = await getJsonConfig<{ enabled?: boolean }>("push", { enabled: true });
  return value.enabled !== false;
}

export async function markPushTokenSeen(token: string): Promise<void> {
  await db.update(riderPushTokens).set({ lastSeenAt: new Date(), failureCount: 0, lastError: null, updatedAt: new Date() }).where(eq(riderPushTokens.token, token));
}

export type PushMessage = {
  title: string;
  body: string;
  kind: string;
  data?: Record<string, string>;
};

export type PushResult = {
  sent: number;
  failed: number;
  invalidTokenIds: string[];
  error?: string;
};

function messaging(): Messaging | null {
  const app = getFirebaseApp();
  return app ? getMessaging(app) : null;
}

/** Sends to every active device token for a rider, pruning tokens FCM reports as invalid. */
export async function sendRiderPush(riderId: string, message: PushMessage): Promise<PushResult> {
  const m = messaging();
  if (!m) return { sent: 0, failed: 0, invalidTokenIds: [], error: "FCM credentials not configured" };
  if (!(await pushEnabled())) return { sent: 0, failed: 0, invalidTokenIds: [], error: "Push disabled by config" };
  const tokens = await db.select().from(riderPushTokens)
    .where(and(eq(riderPushTokens.riderId, riderId), eq(riderPushTokens.platform, "ANDROID")));
  if (!tokens.length) return { sent: 0, failed: 0, invalidTokenIds: [], error: "No active device token for rider" };

  const data: Record<string, string> = { kind: message.kind, ...(message.data ?? {}) };
  let sent = 0;
  const invalidTokenIds: string[] = [];
  const errors: string[] = [];
  for (const token of tokens) {
    try {
      await m.send({
        token: token.token,
        notification: { title: message.title, body: message.body },
        android: {
          priority: message.kind === "OFFER_NEW" ? "high" : "normal",
          notification: { channelId: "savour_orders", sound: "default" },
        },
        data,
      });
      sent++;
      await db.update(riderPushTokens).set({ lastSeenAt: new Date(), failureCount: 0, lastError: null, updatedAt: new Date() }).where(eq(riderPushTokens.id, token.id));
    } catch (e) {
      const code = (e as { code?: string }).code ?? "";
      const msg = (e as Error).message ?? "FCM send failed";
      if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token", "messaging/sender-id-mismatch"].includes(code)) {
        invalidTokenIds.push(token.id);
      } else {
        errors.push(msg.slice(0, 180));
        await db.update(riderPushTokens).set({ failureCount: sql`${riderPushTokens.failureCount} + 1`, lastError: msg.slice(0, 240), updatedAt: new Date() }).where(eq(riderPushTokens.id, token.id));
      }
    }
  }
  if (invalidTokenIds.length) await db.delete(riderPushTokens).where(inArray(riderPushTokens.id, invalidTokenIds));
  const result: PushResult = { sent, failed: tokens.length - sent - invalidTokenIds.length, invalidTokenIds };
  if (errors.length) result.error = errors[0];
  if (sent || invalidTokenIds.length) log("info", "push.fcm_sent", { riderId, sent, invalid: invalidTokenIds.length });
  return result;
}
