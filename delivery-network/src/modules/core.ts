import { db } from "@/db";
import { auditLogs, deliveryEvents, notifications, outboundEvents } from "@/db/schema";
import { CUSTOMER_STATUS_MAP, type TaskStatus } from "@/lib/constants";
import { getJsonConfig } from "./config";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbLike = typeof db | Tx;

export async function audit(
  d: DbLike,
  a: { actorType: string; actorId?: string | null; action: string; entityType?: string; entityId?: string; ip?: string; payload?: unknown },
) {
  await d.insert(auditLogs).values({
    actorType: a.actorType,
    actorId: a.actorId ?? null,
    action: a.action,
    entityType: a.entityType,
    entityId: a.entityId,
    ip: a.ip,
    payload: a.payload ?? null,
  });
}

export async function recordEvent(
  d: DbLike,
  e: {
    taskId: string;
    type: string;
    from?: string | null;
    to?: string | null;
    actorType: string;
    actorId?: string | null;
    lat?: number | null;
    lng?: number | null;
    payload?: unknown;
  },
) {
  await d.insert(deliveryEvents).values({
    taskId: e.taskId,
    type: e.type,
    fromStatus: e.from ?? null,
    toStatus: e.to ?? null,
    actorType: e.actorType,
    actorId: e.actorId ?? null,
    lat: e.lat ?? null,
    lng: e.lng ?? null,
    payload: e.payload ?? null,
  });
}

type Channel = "IN_APP" | "PUSH" | "SMS";
export type NotificationPolicy = Record<string, Channel[]>;
export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicy = {
  OFFER_NEW: ["IN_APP", "PUSH"],
  OFFER_EXPIRING: ["IN_APP", "PUSH"],
  OFFER_EXPIRED: ["IN_APP"],
  ASSIGNMENT_CONFIRMED: ["IN_APP"],
  ASSIGNMENT_CANCELLED: ["IN_APP", "PUSH"],
  RESTAURANT_READY: ["IN_APP", "PUSH"],
  PICKUP_CONFIRMED: ["IN_APP"],
  DELIVERY_COMPLETED: ["IN_APP"],
  DELIVERY_EXCEPTION: ["IN_APP"],
  EARNINGS_CREDITED: ["IN_APP"],
  CASH_HANDOVER: ["IN_APP", "PUSH"],
  PAYOUT_UPDATE: ["IN_APP", "PUSH", "SMS"],
  SUPPORT_REPLY: ["IN_APP", "PUSH"],
  ACCOUNT_UPDATE: ["IN_APP", "PUSH", "SMS"],
  ADMIN_ALERT: ["IN_APP"],
  MERCHANT_UPDATE: ["IN_APP"],
};

export async function notify(
  d: DbLike,
  n: { recipientType: "RIDER" | "MERCHANT" | "ADMIN"; recipientId: string; kind: string; title: string; body: string; data?: unknown },
) {
  const policy = await getJsonConfig<NotificationPolicy>("notifications", DEFAULT_NOTIFICATION_POLICY);
  const channels = policy[n.kind] ?? ["IN_APP"];
  const rows = channels
    .filter((c) => n.recipientType === "RIDER" || c === "IN_APP")
    .map((channel) => ({
      recipientType: n.recipientType,
      recipientId: n.recipientId,
      channel,
      kind: n.kind,
      title: n.title,
      body: n.body,
      data: n.data ?? null,
      status: channel === "IN_APP" ? "SENT" : "PENDING",
      sentAt: channel === "IN_APP" ? new Date() : null,
    }));
  if (rows.length) await d.insert(notifications).values(rows);
}

export type OutboundTask = {
  id: string;
  marketplaceOrderId: string;
  status: string;
};

/** Transactional outbox: versioned, signed delivery events for the Marketplace (authoritative order system). */
export async function emitOutbound(
  d: DbLike,
  task: OutboundTask,
  topic: string,
  data: Record<string, unknown> = {},
) {
  const status = task.status as TaskStatus;
  const row = {
    topic,
    version: 1,
    marketplaceOrderId: task.marketplaceOrderId,
    taskId: task.id,
    payload: {
      topic,
      version: 1,
      occurredAt: new Date().toISOString(),
      marketplaceOrderId: task.marketplaceOrderId,
      deliveryTaskId: task.id,
      deliveryStatus: status,
      customerStatus: CUSTOMER_STATUS_MAP[status],
      data,
    },
  };
  await d.insert(outboundEvents).values(row);
}
