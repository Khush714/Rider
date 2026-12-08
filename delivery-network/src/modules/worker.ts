import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { deliveryIncidents, deliveryTasks, notifications, outboundEvents, riders } from "@/db/schema";
import { log } from "@/lib/http";
import { decrypt, hmacHex, requireSecret } from "@/lib/crypto";
import { dispatchDueTasks, expireOffers, releaseOpenOfferTx } from "./dispatch";
import { ensureBaseline, getDispatchConfig } from "./config";
import { setRiderStatusTx } from "./rider-state";
import { sendSms, smsConfigured } from "./sms";
import { pushConfigured, sendRiderPush } from "./push";
import { clampQueueBatchLimit, outboundRetryDelayMs, notificationRetryDelayMs, hasReachedAttemptLimit } from "@/lib/queue-core";

/** Reliable at-least-once delivery of versioned, signed events to the Marketplace. Per-order ordering is preserved. */
export async function processOutbound(limit = 20) {
  const batchLimit = clampQueueBatchLimit(limit, 5);
  if (batchLimit === 0) return 0;

  const url = process.env.MARKETPLACE_EVENT_URL;

  if (!url) {
    const due = await db.execute(sql`
      SELECT id FROM outbound_events
      WHERE status = 'PENDING' AND next_attempt_at <= now()
      ORDER BY created_at, id
      LIMIT ${batchLimit}
    `);
    const ids = (due.rows as { id: string }[]).map((r) => r.id);
    if (ids.length) {
      await db.update(outboundEvents)
        .set({ lastError: "MARKETPLACE_EVENT_URL not configured" })
        .where(and(
          inArray(outboundEvents.id, ids),
          sql`${outboundEvents.lastError} is distinct from 'MARKETPLACE_EVENT_URL not configured'`,
        ));
    }
    return 0;
  }

  const secret = requireSecret(
    process.env.MARKETPLACE_EVENT_SECRET
      ? "MARKETPLACE_EVENT_SECRET"
      : "MARKETPLACE_WEBHOOK_SECRET",
  );

  // Claim only the oldest pending event for each order.
  // SKIP LOCKED prevents concurrent workers claiming the same event.
  const claimed = await db.execute(sql`
    WITH picked AS (
      SELECT e.id
      FROM outbound_events e
      WHERE e.status = 'PENDING'
        AND e.next_attempt_at <= now()
        AND (
          e.claim_token IS NULL
          OR e.claimed_at IS NULL
          OR e.claimed_at < now() - interval '2 minutes'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM outbound_events p
          WHERE p.marketplace_order_id = e.marketplace_order_id
            AND p.status = 'PENDING'
            AND (p.created_at, p.id) < (e.created_at, e.id)
        )
      ORDER BY e.created_at, e.id
      LIMIT ${batchLimit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE outbound_events AS e
    SET claimed_at = now(),
        claim_token = gen_random_uuid()
    FROM picked
    WHERE e.id = picked.id
    RETURNING e.id, e.claim_token
  `);

  const claimRows = claimed.rows as { id: string; claim_token: string }[];
  if (!claimRows.length) return 0;

  const claimTokens = new Map(claimRows.map((r) => [r.id, r.claim_token]));
  const ids = claimRows.map((r) => r.id);
  const rows = await db.select().from(outboundEvents)
    .where(inArray(outboundEvents.id, ids));

  await Promise.all(rows.map(async (ev) => {
    const claimToken = claimTokens.get(ev.id);
    if (!claimToken) return;

    const body = JSON.stringify({ eventId: ev.id, ...(ev.payload as object) });
    const timestamp = String(Math.floor(Date.now() / 1000));

    try {
      const res = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        headers: {
          "content-type": "application/json",
          "x-savour-event-id": ev.id,
          "x-savour-event-version": String(ev.version),
          "x-savour-timestamp": timestamp,
          "x-savour-signature": hmacHex(secret, `${timestamp}.${body}`),
        },
        body,
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      await db.update(outboundEvents)
        .set({
          status: "SENT",
          sentAt: new Date(),
          attempts: ev.attempts + 1,
          lastError: null,
          claimedAt: null,
          claimToken: null,
        })
        .where(and(
          eq(outboundEvents.id, ev.id),
          eq(outboundEvents.claimToken, claimToken),
          eq(outboundEvents.status, "PENDING"),
        ));
    } catch (e) {
      const attempts = ev.attempts + 1;
      const failed = hasReachedAttemptLimit(attempts, 10);
      const message = e instanceof Error ? e.message : String(e);

      await db.update(outboundEvents)
        .set({
          attempts,
          status: failed ? "FAILED" : "PENDING",
          lastError: message.slice(0, 200),
          nextAttemptAt: new Date(
            Date.now() + outboundRetryDelayMs(attempts),
          ),
          claimedAt: null,
          claimToken: null,
        })
        .where(and(
          eq(outboundEvents.id, ev.id),
          eq(outboundEvents.claimToken, claimToken),
          eq(outboundEvents.status, "PENDING"),
        ));

      log(failed ? "error" : "warn", "outbound.delivery_failed", {
        eventId: ev.id,
        topic: ev.topic,
        attempts,
      });
    }
  }));

  return rows.length;
}
/** SMS + push channels. Claims are atomic across concurrent worker instances. */
export async function processNotifications(limit = 5) {
  const batchLimit = clampQueueBatchLimit(limit, 5);
  if (batchLimit === 0) return 0;

  // Claim due notifications atomically. Expired claims are recoverable
  // after 10 minutes if a serverless worker disappears during delivery.
  const claimed = await db.execute(sql`
    WITH picked AS (
      SELECT id
      FROM delivery_notifications
      WHERE status = 'PENDING'
        AND channel IN ('PUSH', 'SMS')
        AND next_attempt_at <= now()
        AND (
          claim_token IS NULL
          OR claimed_at IS NULL
          OR claimed_at < now() - interval '10 minutes'
        )
      ORDER BY next_attempt_at, id
      LIMIT ${batchLimit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE delivery_notifications AS n
    SET claimed_at = now(),
        claim_token = gen_random_uuid()
    FROM picked
    WHERE n.id = picked.id
    RETURNING n.id, n.claim_token
  `);

  const rawClaims = claimed.rows as { id: number | string; claim_token: string }[];
  if (rawClaims.length === 0) return 0;

  // node-postgres may return BIGINT values as strings in raw SQL results.
  const claims = rawClaims.map((claim) => ({
    id: Number(claim.id),
    claim_token: claim.claim_token,
  }));

  if (claims.some((claim) => !Number.isSafeInteger(claim.id))) {
    throw new Error("Notification claim returned an invalid BIGINT ID");
  }

  const claimById = new Map(claims.map((claim) => [claim.id, claim.claim_token]));
  const ids = claims.map((claim) => claim.id);
  const due = await db.select().from(notifications).where(inArray(notifications.id, ids));

  await Promise.all(due.map(async (n) => {
    const claimToken = claimById.get(n.id);
    if (!claimToken) return;

    // A worker may update a notification only while it owns this claim.
    const ownership = and(
      eq(notifications.id, n.id),
      eq(notifications.claimToken, claimToken),
    );
    const releaseClaim = { claimedAt: null, claimToken: null };

    try {
      if (n.channel === "PUSH") {
        if (!pushConfigured()) {
          await db.update(notifications).set({
            status: "NOT_CONFIGURED",
            lastError: "Push provider not configured (set FCM_PROJECT_ID/FCM_CLIENT_EMAIL/FCM_PRIVATE_KEY)",
            attempts: n.attempts + 1,
            ...releaseClaim,
          }).where(ownership);
          return;
        }

        const res = await sendRiderPush(n.recipientId, {
          title: n.title,
          body: n.body,
          kind: n.kind,
          data: n.data && typeof n.data === "object"
            ? Object.fromEntries(
                Object.entries(n.data as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              )
            : undefined,
        });

        if (res.sent > 0) {
          await db.update(notifications).set({
            status: "SENT",
            sentAt: new Date(),
            attempts: n.attempts + 1,
            lastError: res.error ?? null,
            ...releaseClaim,
          }).where(ownership);
        } else {
          const attempts = n.attempts + 1;
          const terminal =
            res.error === "No active device token for rider" ||
            res.error === "Push disabled by config";

          await db.update(notifications).set({
            attempts,
            status: terminal ? "NOT_CONFIGURED" : hasReachedAttemptLimit(attempts, 5) ? "FAILED" : "PENDING",
            lastError: (res.error ?? "Push delivery failed").slice(0, 200),
            ...(terminal ? {} : { nextAttemptAt: new Date(Date.now() + notificationRetryDelayMs(attempts)) }),
            ...releaseClaim,
          }).where(ownership);
        }
        return;
      }

      if (!smsConfigured() || !process.env.MSG91_NOTIFY_TEMPLATE_ID) {
        await db.update(notifications).set({
          status: "NOT_CONFIGURED",
          lastError: "SMS notification template not configured",
          attempts: n.attempts + 1,
          ...releaseClaim,
        }).where(ownership);
        return;
      }

      const [r] = await db.select({ phone: riders.phone })
        .from(riders)
        .where(eq(riders.id, n.recipientId));

      if (!r) throw new Error("recipient missing");

      await sendSms(r.phone, `${n.title}: ${n.body}`.slice(0, 140), "TEXT");

      await db.update(notifications).set({
        status: "SENT",
        sentAt: new Date(),
        attempts: n.attempts + 1,
        ...releaseClaim,
      }).where(ownership);
    } catch (e) {
      const attempts = n.attempts + 1;
      await db.update(notifications).set({
        attempts,
        status: hasReachedAttemptLimit(attempts, 5) ? "FAILED" : "PENDING",
        lastError: (e as Error).message.slice(0, 200),
        nextAttemptAt: new Date(Date.now() + notificationRetryDelayMs(attempts)),
        ...releaseClaim,
      }).where(ownership);
    }
  }));

  return claims.length;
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
export async function tick() {
  if (running) return;
  running = true;
  try {
    await ensureBaseline();
    for (const job of [dispatchDueTasks, expireOffers, markStaleRiders, detectDelays, processOutbound, processNotifications, purgeExpired]) {
      try { await job(); } catch (e) { log("error", "worker.job_failed", { job: job.name, err: (e as Error).message }); }
    }
  } finally {
    running = false;
  }
}

export { decrypt };
