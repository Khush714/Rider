import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { authenticateRiderToken } from "@/modules/auth";
import { rateLimit } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Authenticated realtime channel (Server-Sent Events) for ONE rider's own notifications and offers.
 * - Auth via Authorization header (fetch-stream client), never a query-string token.
 * - Ordered by monotonically increasing notification id; clients dedupe on id and resume with Last-Event-ID.
 * - Rider location is never broadcast on this channel.
 * - Connection lifetime is capped so clients re-authenticate; clients fall back to polling if the stream fails.
 */
export async function GET(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  let riderId: string;
  try {
    riderId = (await authenticateRiderToken(token, false)).riderId;
    rateLimit(`stream:${riderId}`, 20, 60_000);
  } catch (e) {
    const status = (e as { status?: number }).status ?? 401;
    return Response.json({ error: { code: status === 429 ? "RATE_LIMITED" : "UNAUTHORIZED", message: "Not authorised" } }, { status });
  }
  const enc = new TextEncoder();
  let last = Number(req.headers.get("last-event-id") ?? "");
  if (!Number.isFinite(last) || !last) {
    const [row] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.recipientType, "RIDER"), eq(notifications.recipientId, riderId))).orderBy(desc(notifications.id)).limit(1);
    last = row?.id ?? 0;
  }
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => { if (!closed) controller.enqueue(enc.encode(s)); };
      const started = Date.now();
      let lastPing = 0;
      send("retry: 3000\n\n");
      req.signal.addEventListener("abort", () => { closed = true; try { controller.close(); } catch { /* already closed */ } });
      while (!closed && Date.now() - started < 4 * 60_000) {
        try {
          const rows = await db.select().from(notifications)
            .where(and(eq(notifications.recipientType, "RIDER"), eq(notifications.recipientId, riderId), eq(notifications.channel, "IN_APP"), gt(notifications.id, last)))
            .orderBy(notifications.id).limit(50);
          for (const n of rows) {
            last = n.id;
            send(`id: ${n.id}\nevent: notification\ndata: ${JSON.stringify({ id: n.id, kind: n.kind, title: n.title, body: n.body, data: n.data, createdAt: n.createdAt })}\n\n`);
          }
          if (Date.now() - lastPing > 15_000) { send(`: ping ${Date.now()}\n\n`); lastPing = Date.now(); }
        } catch { /* transient DB error: keep the stream, retry next tick */ }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!closed) { closed = true; try { controller.close(); } catch { /* noop */ } }
    },
    cancel() { closed = true; },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
