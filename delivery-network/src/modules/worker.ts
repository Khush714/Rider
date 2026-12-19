import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import type { PoolClient } from "pg";
import { deliveryIncidents, deliveryTasks, notifications, outboundEvents, riders } from "@/db/schema";
import { log } from "@/lib/http";
import { decrypt, hmacHex, requireSecret } from "@/lib/crypto";
import { dispatchDueTasks, expireOffers, releaseOpenOfferTx } from "./dispatch";
import { ensureBaseline, getDispatchConfig } from "./config";
import { setRiderStatusTx } from "./rider-state";
import { sendSms, smsConfigured } from "./sms";
import { pushConfigured, sendRiderPush } from "./push";

/** Reliable at-least-once delivery of versioned, signed events to the Marketplace. Per-order ordering is preserved. */
export async function processOutbound(limit = 20) {
  const url = process.env.MARKETPLACE_EVENT_URL;
  const due = await db.execute(sql`SELECT e.id FROM outbound_events e
    WHERE e.status = 'PENDING' AND e.next_attempt_at <= now()
      AND NOT EXISTS (SELECT 1 FROM outbound_events p WHERE p.marketplace_order_id = e.marketplace_order_id AND p.status = 'PENDING' AND p.created_at < e.created_at)
    ORDER BY e.created_at LIMIT ${limit}`);
  const ids = (due.rows as { id: string }[]).map((r) => r.id);
  if (!ids.length) return 0;
  if (!url) {
    // Not silent: surface in system health; events stay queued until MARKETPLACE_EVENT_URL is configured.
    await db.update(outboundEvents).set({ lastError: "MARKETPLACE_EVENT_URL not configured" }).where(and(inArray(outboundEvents.id, ids), sql`${outboundEvents.lastError} is distinct from 'MARKETPLACE_EVENT_URL not configured'`));
    return 0;
  }
  const secret = requireSecret(process.env.MARKETPLACE_EVENT_SECRET ? "MARKETPLACE_EVENT_SECRET" : "MARKETPLACE_WEBHOOK_SECRET");
  const rows = await db.select().from(outboundEvents).where(inArray(outboundEvents.id, ids));
  for (const ev of rows) {
    const body = JSON.stringify({ eventId: ev.id, ...(ev.payload as object) });
    const ts = String(Math.floor(Date.now() / 1000));
    try {
      const res = await fetch(url, {
        method: "POST", signal: AbortSignal.timeout(8000),
        headers: { "content-type": "application/json", "x-savour-event-id": ev.id, "x-savour-event-version": String(ev.version), "x-savour-timestamp": ts, "x-savour-signature": hmacHex(secret, `${ts}.${body}`) },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await db.update(outboundEvents).set({ status: "SENT", sentAt: new Date(), attempts: ev.attempts + 1, lastError: null }).where(eq(outboundEvents.id, ev.id));
    } catch (e) {
      const attempts = ev.attempts + 1;
      const failed = attempts >= 10;
      await db.update(outboundEvents).set({ attempts, status: failed ? "FAILED" : "PENDING", lastError: (e as Error).message.slice(0, 200), nextAttemptAt: new Date(Date.now() + Math.min(3600, 15 * 2 ** attempts) * 1000) }).where(eq(outboundEvents.id, ev.id));
      log(failed ? "error" : "warn", "outbound.delivery_failed", { eventId: ev.id, topic: ev.topic, attempts });
    }
  }
  return rows.length;
}

/** SMS + push channels. In-app notifications are delivered via the realtime stream and need no queue. */
export async function processNotifications(limit = 30) {
  const due = await db.select().from(notifications).where(and(eq(notifications.status, "PENDING"), inArray(notifications.channel, ["SMS", "PUSH"]), lt(notifications.nextAttemptAt, new Date()))).limit(limit);
  for (const n of due) {
    try {
      if (n.channel === "PUSH") {
        if (!pushConfigured()) {
          await db.update(notifications).set({ status: "NOT_CONFIGURED", lastError: "Push provider not configured (set FCM_PROJECT_ID/FCM_CLIENT_EMAIL/FCM_PRIVATE_KEY)", attempts: n.attempts + 1 }).where(eq(notifications.id, n.id));
          continue;
        }
        const res = await sendRiderPush(n.recipientId, { title: n.title, body: n.body, kind: n.kind, data: n.data && typeof n.data === "object" ? Object.fromEntries(Object.entries(n.data as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : undefined });
        if (res.sent > 0) {
          await db.update(notifications).set({ status: "SENT", sentAt: new Date(), attempts: n.attempts + 1, lastError: res.error ?? null }).where(eq(notifications.id, n.id));
        } else {
          const attempts = n.attempts + 1;
          const terminal = res.error === "No active device token for rider" || res.error === "Push disabled by config";
          await db.update(notifications).set({ attempts, status: terminal ? "NOT_CONFIGURED" : attempts >= 5 ? "FAILED" : "PENDING", lastError: (res.error ?? "Push delivery failed").slice(0, 200), ...(terminal ? {} : { nextAttemptAt: new Date(Date.now() + 60_000 * attempts) }) }).where(eq(notifications.id, n.id));
        }
        continue;
      }
      if (!smsConfigured() || !process.env.MSG91_NOTIFY_TEMPLATE_ID) {
        await db.update(notifications).set({ status: "NOT_CONFIGURED", lastError: "SMS notification template not configured", attempts: n.attempts + 1 }).where(eq(notifications.id, n.id));
        continue;
      }
      const [r] = await db.select({ phone: riders.phone }).from(riders).where(eq(riders.id, n.recipientId));
      if (!r) throw new Error("recipient missing");
      await sendSms(r.phone, `${n.title}: ${n.body}`.slice(0, 140), "TEXT");
      await db.update(notifications).set({ status: "SENT", sentAt: new Date(), attempts: n.attempts + 1 }).where(eq(notifications.id, n.id));
    } catch (e) {
      const attempts = n.attempts + 1;
      await db.update(notifications).set({ attempts, status: attempts >= 5 ? "FAILED" : "PENDING", lastError: (e as Error).message.slice(0, 200), nextAttemptAt: new Date(Date.now() + 60_000 * attempts) }).where(eq(notifications.id, n.id));
    }
  }
  return due.length;
}

export async function markStaleRiders() {
  const cfg = await getDispatchConfig();
  const stale = await db.execute(sql`SELECT rider_id FROM rider_availability WHERE status IN ('AVAILABLE','TEMPORARILY_UNAVAILABLE') AND COALESCE(last_seen_at, status_changed_at) < now() - (${cfg.staleRiderMinutes}::int * interval '1 minute') LIMIT 50`);
  for (const { rider_id } of stale.rows as { rider_id: string }[]) {
    let released: string | null = null;
    await db.transaction(async (tx) => {
      released = await releaseOpenOfferTx(tx, rider_id, "RIDER_STALE");
      await setRiderStatusTx(tx, rider_id, "OFFLINE", { reason: "AUTO_STALE_NO_HEARTBEAT" });
    });
    log("info", "rider.auto_offline", { riderId: rider_id, released: !!released });
  }
}

export async function detectDelays() {
  const cfg = await getDispatchConfig();
  const late = await db.select({ id: deliveryTasks.id, riderId: deliveryTasks.riderId }).from(deliveryTasks)
    .where(and(sql`${deliveryTasks.status} not in ('DELIVERED','FAILED','CANCELLED')`, sql`${deliveryTasks.createdAt} < now() - (${cfg.slaMinutes}::int * interval '1 minute')`)).limit(100);
  for (const t of late) {
    await db.insert(deliveryIncidents).values({ taskId: t.id, riderId: t.riderId, kind: "DELAYED", severity: "MEDIUM", reason: `Exceeded ${cfg.slaMinutes} min SLA`, reportedByType: "SYSTEM" }).onConflictDoNothing();
  }
}

let lastPurge = 0;
/** Retention: precise GPS history is deleted after `locationRetentionDays`; OTP and idempotency records are short-lived. */
export async function purgeExpired() {
  if (Date.now() - lastPurge < 10 * 60_000) return;
  lastPurge = Date.now();
  const cfg = await getDispatchConfig();
  const res = await db.execute(sql`DELETE FROM rider_locations WHERE id IN (SELECT id FROM rider_locations WHERE received_at < now() - (${cfg.locationRetentionDays}::int * interval '1 day') LIMIT 20000)`);
  await db.execute(sql`DELETE FROM rider_otps WHERE created_at < now() - interval '1 day'`);
  await db.execute(sql`DELETE FROM idempotency_keys WHERE created_at < now() - interval '30 days'`);
  await db.execute(sql`DELETE FROM rider_sessions WHERE expires_at < now() - interval '7 days'`);
  if (res.rowCount) log("info", "retention.locations_purged", { rows: res.rowCount });
}

let running = false;
const WORKER_ADVISORY_LOCK_KEY = "73190412026001";

/** Serializes worker runs across serverless instances using a transaction-scoped PostgreSQL lock. */
export async function tick() {
  if (running) return;
  running = true;
  let client: PoolClient | undefined;
  let transactionOpen = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;

    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock($1::bigint) AS locked",
      [WORKER_ADVISORY_LOCK_KEY],
    );

    if (!lock.rows[0]?.locked) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return;
    }

    await ensureBaseline();
    for (const job of [expireOffers, dispatchDueTasks, markStaleRiders, detectDelays, processOutbound, processNotifications, purgeExpired]) {
      try { await job(); } catch (e) { log("error", "worker.job_failed", { job: job.name, err: (e as Error).message }); }
    }

    await client.query("COMMIT");
    transactionOpen = false;
  } finally {
    if (transactionOpen && client) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
    client?.release();
    running = false;
  }
}
export { decrypt };
