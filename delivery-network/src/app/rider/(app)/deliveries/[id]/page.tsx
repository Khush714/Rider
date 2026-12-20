"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { ApiRequestError, apiRequest } from "@/components/rider-v2/rider-v2/providers";
import {
  Card,
  ErrorState,
  PageHeader,
  Skeleton,
  StatusPill,
  buttonStyles,
  cx,
} from "@/components/rider-v2/rider-v2/ui";
import { Icon, type IconName } from "@/components/rider-v2/rider-v2/icons";
import { formatDayTime, formatKm, formatMinutes, formatPaise, formatTime } from "@/lib/redesign/redesign/format";
import { buildTimeline, statusLabel, type OrderDTO } from "@/lib/redesign/redesign/order-config";

async function fetcher(url: string): Promise<{ order: OrderDTO }> {
  return apiRequest<{ order: OrderDTO }>(url);
}

const STATUS_TONES: Record<string, "brand" | "success" | "danger" | "neutral" | "warn"> = {
  offered: "warn",
  accepted: "brand",
  arrived_pickup: "brand",
  picked_up: "brand",
  arrived_drop: "brand",
  delivered: "success",
  cancelled: "danger",
  declined: "neutral",
  expired: "neutral",
};

export default function DeliveryDetailPage() {
  const params = useParams<{ id: string }>();
  const orderId = params?.id;
  const { data, error, isLoading, mutate } = useSWR<{ order: OrderDTO }>(
    orderId ? `/api/orders/${orderId}` : null,
    fetcher,
    { revalidateOnFocus: true, shouldRetryOnError: false },
  );
  const order = data?.order ?? null;

  return (
    <>
      <PageHeader
        title="Delivery details"
        subtitle={order ? `#${order.code}` : "Loading…"}
        backHref="/rider/deliveries"
        right={order ? <StatusPill tone={STATUS_TONES[order.status] ?? "neutral"}>{statusLabel(order.status)}</StatusPill> : null}
      />

      {isLoading && !order ? (
        <div className="space-y-4 px-5 pt-5">
          <Skeleton className="h-28 rounded-[1.5rem]" />
          <Skeleton className="h-40 rounded-[1.5rem]" />
          <Skeleton className="h-56 rounded-[1.5rem]" />
        </div>
      ) : error && !order ? (
        <ErrorState
          title="We couldn't load this delivery"
          description={(error as ApiRequestError).status === 404 ? "This delivery isn't available on your account." : (error as ApiRequestError).message}
          onRetry={() => void mutate()}
        />
      ) : order ? (
        <div className="space-y-4 px-5 pt-5">
          {/* Earnings */}
          <Card className="border-brand/15">
            <p className="text-[0.64rem] font-bold uppercase tracking-[0.16em] text-ink-muted">
              {order.status === "delivered" ? "Earned on this delivery" : "Payout"}
            </p>
            <p className="tnum mt-1.5 text-[2rem] font-extrabold leading-none tracking-tight text-ink">
              {order.status === "delivered" ? formatPaise(order.earnings.totalPaise) : "—"}
            </p>
            {order.status === "delivered" ? (
              <>
                <dl className="mt-4 space-y-2 border-t border-line/80 pt-4 text-[0.85rem]">
                  <Row label="Base fare" value={formatPaise(order.earnings.basePaise)} />
                  <Row label="Distance pay" value={formatPaise(order.earnings.distancePaise)} />
                  {order.earnings.tipPaise > 0 ? (
                    <Row label="Customer tip" value={formatPaise(order.earnings.tipPaise)} />
                  ) : null}
                  {order.earnings.incentivePaise > 0 ? (
                    <Row label="Daily incentive" value={formatPaise(order.earnings.incentivePaise)} />
                  ) : null}
                </dl>
                <div className="mt-3 flex flex-wrap gap-2">
                  <StatusPill
                    tone={
                      order.payoutStatus === "paid"
                        ? "success"
                        : order.payoutStatus === "processing"
                          ? "info"
                          : "warn"
                    }
                  >
                    {order.payoutStatus === "paid"
                      ? "Settled in payout"
                      : order.payoutStatus === "processing"
                        ? "Payout processing"
                        : "In available balance"}
                  </StatusPill>
                  {order.promisedAt && order.deliveredAt ? (
                    <StatusPill tone={new Date(order.deliveredAt) <= new Date(order.promisedAt) ? "success" : "warn"}>
                      {new Date(order.deliveredAt) <= new Date(order.promisedAt) ? "On time" : "Late"}
                    </StatusPill>
                  ) : null}
                </div>
              </>
            ) : (
              <p className="mt-2 text-[0.85rem] leading-relaxed text-ink-soft">
                {order.status === "cancelled"
                  ? order.cancelReason ?? "This delivery was cancelled before completion."
                  : "Earnings are added once the delivery is completed."}
              </p>
            )}
          </Card>

          {/* Route */}
          <Card>
            <h2 className="text-[0.92rem] font-bold tracking-tight text-ink">Route</h2>
            <div className="mt-4 flex gap-3.5">
              <div className="flex w-4 flex-col items-center pt-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-brand" />
                <span className="my-1 w-px flex-1 border-l border-dashed border-line-strong" />
                <span className="h-2.5 w-2.5 rounded-full bg-ink" />
              </div>
              <div className="min-w-0 flex-1 space-y-4">
                <div>
                  <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Pickup</p>
                  <p className="mt-0.5 text-[0.95rem] font-bold text-ink">{order.restaurant.name}</p>
                  <p className="text-[0.8rem] leading-snug text-ink-soft">
                    {order.restaurant.address}, {order.restaurant.area}
                  </p>
                </div>
                <div>
                  <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Drop</p>
                  <p className="mt-0.5 text-[0.95rem] font-bold text-ink">{order.customer.area}</p>
                  <p className="text-[0.8rem] leading-snug text-ink-soft">{order.customer.address}</p>
                  {order.customer.notes ? (
                    <p className="mt-2 rounded-xl bg-warn-soft px-3 py-2 text-[0.78rem] leading-snug text-warn">
                      {order.customer.notes}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line/80 pt-4">
              <Fact icon="store" label="Pickup ride" value={formatKm(order.pickupDistanceKm)} />
              <Fact icon="navigation" label="Delivery ride" value={formatKm(order.deliveryDistanceKm)} />
              <Fact icon="clock" label="ETA at accept" value={formatMinutes(order.etaMinutes)} />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusPill tone={order.payment.method === "cod" ? "warn" : "info"}>
                {order.payment.method === "cod"
                  ? `COD · ${formatPaise(order.payment.codPaise)}`
                  : "Prepaid"}
              </StatusPill>
              <StatusPill tone="neutral">{order.restaurant.cuisine}</StatusPill>
            </div>
          </Card>

          {/* Timeline */}
          <Card>
            <h2 className="text-[0.92rem] font-bold tracking-tight text-ink">Timeline</h2>
            {order.events && order.events.length > 0 ? (
              <ol className="mt-3 space-y-0">
                {order.events.map((event, index) => {
                  const isLast = index === order.events!.length - 1;
                  return (
                    <li key={event.id} className="flex gap-3">
                      <div className="flex w-5 flex-none flex-col items-center">
                        <span className="mt-1 grid h-5 w-5 place-items-center rounded-full bg-brand-soft text-brand">
                          <Icon name="check" className="h-3 w-3" strokeWidth={2.6} />
                        </span>
                        {!isLast ? <span className="my-0.5 w-0.5 flex-1 rounded-full bg-line" /> : null}
                      </div>
                      <div className={cx("flex flex-1 items-start justify-between gap-3", isLast ? "pb-0" : "pb-4")}>
                        <div className="min-w-0">
                          <p className="text-[0.85rem] font-semibold leading-snug text-ink">{event.label}</p>
                          {event.detail ? (
                            <p className="mt-0.5 text-[0.78rem] leading-snug text-ink-soft">{event.detail}</p>
                          ) : null}
                        </div>
                        <span className="tnum shrink-0 text-[0.72rem] text-ink-muted">{formatTime(event.at)}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <ol className="mt-3 space-y-2">
                {buildTimeline(order).map((step) => (
                  <li key={step.key} className="flex items-center justify-between gap-3 text-[0.85rem]">
                    <span className={step.state === "upcoming" ? "text-ink-muted" : "font-medium text-ink"}>
                      {step.label}
                    </span>
                    <span className="tnum text-[0.75rem] text-ink-muted">{step.at ? formatTime(step.at) : "—"}</span>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <p className="px-1 pb-2 text-[0.74rem] leading-snug text-ink-muted">
            Created {formatDayTime(order.createdAt)}
            {order.acceptedAt ? ` · Accepted ${formatDayTime(order.acceptedAt)}` : ""}
            {order.deliveredAt ? ` · Delivered ${formatDayTime(order.deliveredAt)}` : ""}
          </p>

          <div className="flex gap-2.5 pb-4">
            <Link
              href="/rider/"
              className={buttonStyles({ variant: "secondary", fullWidth: true })}
            >
              <Icon name="headset" className="h-4 w-4" />
              Get help with this delivery
            </Link>
          </div>
        </div>
      ) : null}
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="tnum font-semibold text-ink">{value}</dd>
    </div>
  );
}

function Fact({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-ink-muted">
        <Icon name={icon} className="h-3.5 w-3.5" />
        <p className="text-[0.62rem] font-bold uppercase tracking-[0.12em]">{label}</p>
      </div>
      <p className="tnum mt-1 text-[0.9rem] font-bold text-ink">{value}</p>
    </div>
  );
}
