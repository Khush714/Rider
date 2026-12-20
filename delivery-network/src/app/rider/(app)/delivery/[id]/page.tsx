"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import useSWR from "swr";
import { ApiRequestError, apiRequest, useRiderState } from "@/components/rider-v2/rider-v2/providers";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  ProgressBar,
  Sheet,
  Skeleton,
  StatusPill,
  TextAreaField,
  buttonStyles,
  cx,
  useToast,
} from "@/components/rider-v2/rider-v2/ui";
import { Icon, type IconName } from "@/components/rider-v2/rider-v2/icons";
import {
  buildTimeline,
  getStageView,
  statusLabel,
  type OrderAction,
  type OrderDTO,
  type OrderStatus,
} from "@/lib/redesign/redesign/order-config";
import { formatDayTime, formatKm, formatMinutes, formatPaise, formatTime } from "@/lib/redesign/redesign/format";
import { SUPPORT_ISSUE_CATEGORIES } from "@/lib/redesign/redesign/network-data";
import type { PreferencesDTO, RouteDTO } from "@/lib/redesign/redesign/types";

const DeliveryMap = dynamic(() => import("@/components/rider-v2/rider-v2/delivery-map"), {
  ssr: false,
  loading: () => <div className="sv-skeleton h-full w-full rounded-none" />,
});

async function orderFetcher(url: string): Promise<{ order: OrderDTO }> {
  return apiRequest<{ order: OrderDTO }>(url);
}

async function routeFetcher(url: string): Promise<RouteDTO> {
  return apiRequest<RouteDTO>(url);
}

async function preferencesFetcher(url: string): Promise<{ preferences: PreferencesDTO }> {
  return apiRequest<{ preferences: PreferencesDTO }>(url);
}

export default function ActiveDeliveryPage() {
  const params = useParams<{ id: string }>();
  const orderId = params?.id;
  const router = useRouter();
  const toast = useToast();
  const { riderPoint, refresh, geo } = useRiderState();

  const { data, error, isLoading, mutate } = useSWR<{ order: OrderDTO }>(
    orderId ? `/api/orders/${orderId}` : null,
    orderFetcher,
    { refreshInterval: 6000, keepPreviousData: true, shouldRetryOnError: false },
  );
  const { data: preferencesData } = useSWR<{ preferences: PreferencesDTO }>(
    "/api/rider/preferences",
    preferencesFetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const order = data?.order ?? null;
  const stage = useMemo(() => (order ? getStageView(order) : null), [order]);
  const timeline = useMemo(() => (order ? buildTimeline(order) : []), [order]);

  const [recenterSignal, setRecenterSignal] = useState(0);
  const [busyAction, setBusyAction] = useState<OrderAction | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueCategory, setIssueCategory] = useState<string>(SUPPORT_ISSUE_CATEGORIES[0]);
  const [issueMessage, setIssueMessage] = useState("");
  const [issueBusy, setIssueBusy] = useState<"report" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [completed, setCompleted] = useState<OrderDTO | null>(null);

  const targetPoint = useMemo(() => {
    if (!order || !stage) return null;
    if (stage.target === "drop") return { lat: order.customer.lat, lng: order.customer.lng };
    if (stage.target === "pickup") return { lat: order.restaurant.lat, lng: order.restaurant.lng };
    return null;
  }, [order, stage]);

  const fromPoint = useMemo(() => {
    if (riderPoint) return { lat: riderPoint.lat, lng: riderPoint.lng };
    if (order) return { lat: order.restaurant.lat, lng: order.restaurant.lng };
    return null;
  }, [riderPoint, order]);

  const routeKey =
    fromPoint && targetPoint
      ? `/api/route?from=${fromPoint.lat.toFixed(4)},${fromPoint.lng.toFixed(4)}&to=${targetPoint.lat.toFixed(4)},${targetPoint.lng.toFixed(4)}`
      : null;

  const { data: routeData } = useSWR<RouteDTO>(routeKey, routeFetcher, {
    refreshInterval: 30_000,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: true,
  });

  const routeLive: "idle" | "live" | "estimate" = routeData
    ? routeData.source === "osrm"
      ? "live"
      : "estimate"
    : "idle";

  const submitAction = useCallback(
    async (action: OrderAction) => {
      if (!order || busyAction) return;
      setBusyAction(action);
      try {
        const result = await apiRequest<{ order: OrderDTO; alreadyApplied: boolean }>(
          `/api/orders/${order.id}/transition`,
          { method: "POST", body: JSON.stringify({ action }) },
        );
        await Promise.all([mutate(), refresh()]);
        if (result.order.status === "delivered") {
          setCompleted(result.order);
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            navigator.vibrate([0, 90, 60, 160]);
          }
        }
      } catch (requestError) {
        const err = requestError as ApiRequestError;
        toast({ tone: "error", title: "Couldn't update the delivery", message: err.message });
        await Promise.all([mutate(), refresh()]);
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, mutate, order, refresh, toast],
  );

  const submitIssue = useCallback(
    async (cancel: boolean) => {
      if (!order || issueBusy) return;
      setIssueBusy(cancel ? "cancel" : "report");
      try {
        const result = await apiRequest<{ reference: string; cancelled: boolean }>(
          `/api/orders/${order.id}/issue`,
          {
            method: "POST",
            body: JSON.stringify({
              category: issueCategory,
              message: issueMessage.trim() || null,
              cancel,
            }),
          },
        );
        setIssueOpen(false);
        setConfirmCancel(false);
        setIssueMessage("");
        if (result.cancelled) {
          toast({
            tone: "info",
            title: "Delivery cancelled",
            message: `Order returned to dispatch. Support reference ${result.reference}.`,
          });
          await Promise.all([mutate(), refresh()]);
          router.replace("/rider/");
        } else {
          toast({
            tone: "success",
            title: "Support request raised",
            message: `Reference ${result.reference}. Rider care will reach out shortly.`,
          });
        }
      } catch (requestError) {
        const err = requestError as ApiRequestError;
        toast({ tone: "error", title: "Couldn't send that", message: err.message });
      } finally {
        setIssueBusy(null);
      }
    },
    [issueBusy, issueCategory, issueMessage, mutate, order, refresh, router, toast],
  );

  if (isLoading && !order) return <DeliverySkeleton />;

  if (error && !order) {
    const status = (error as ApiRequestError).status;
    return (
      <div className="px-5 pt-[max(1.5rem,env(safe-area-inset-top))]">
        {status === 404 ? (
          <EmptyState
            icon="package"
            title="Delivery not found"
            description="This delivery isn't assigned to your account any more."
            action={
              <Link href="/rider/" className={buttonStyles({ variant: "secondary", size: "sm" })}>
                Back to home
              </Link>
            }
          />
        ) : (
          <ErrorState
            title="We couldn't load this delivery"
            description={(error as ApiRequestError).message}
            onRetry={() => void mutate()}
          />
        )}
      </div>
    );
  }

  if (!order) return <DeliverySkeleton />;

  const mapping: Record<OrderStatus, { tone: "brand" | "success" | "danger" | "neutral" | "warn"; label: string }> = {
    offered: { tone: "warn", label: "Awaiting acceptance" },
    accepted: { tone: "brand", label: statusLabel("accepted") },
    arrived_pickup: { tone: "brand", label: statusLabel("arrived_pickup") },
    picked_up: { tone: "brand", label: statusLabel("picked_up") },
    arrived_drop: { tone: "brand", label: statusLabel("arrived_drop") },
    delivered: { tone: "success", label: statusLabel("delivered") },
    cancelled: { tone: "danger", label: statusLabel("cancelled") },
    declined: { tone: "danger", label: statusLabel("declined") },
    expired: { tone: "neutral", label: statusLabel("expired") },
  };
  const statusMeta = mapping[order.status];
  const canCancel = order.status === "accepted" || order.status === "arrived_pickup";
  const navigationTarget = stage?.target === "drop" ? order.customer : order.restaurant;
  const navApp = preferencesData?.preferences.navApp ?? "google";

  const openExternalNavigation = () => {
    if (!navigationTarget) return;
    const label = navigationTarget === order.customer ? order.customer.area : order.restaurant.name;
    const destination = `${navigationTarget.lat},${navigationTarget.lng}`;
    const url =
      navApp === "apple"
        ? `https://maps.apple.com/?daddr=${destination}&q=${encodeURIComponent(label)}`
        : `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const locationSourceLabel =
    geo.status === "granted"
      ? "Live GPS"
      : riderPoint?.source === "last_known"
        ? "Last known location"
        : "Approximate location";

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas">
      {/* Live map */}
      <div className="relative h-[42dvh] min-h-[250px] flex-none">
        <DeliveryMap
          rider={fromPoint}
          pickup={{ lat: order.restaurant.lat, lng: order.restaurant.lng }}
          drop={{ lat: order.customer.lat, lng: order.customer.lng }}
          route={routeData?.coordinates ?? null}
          focus={stage?.target ?? null}
          recenterSignal={recenterSignal}
        />

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-4 pt-[max(0.9rem,env(safe-area-inset-top))]">
          <div className="pointer-events-auto flex items-center gap-2">
            <Link
              href="/rider/"
              aria-label="Back to home"
              className="sv-glass grid h-11 w-11 place-items-center rounded-full text-ink shadow-float transition active:scale-95"
            >
              <Icon name="chevronLeft" className="h-5 w-5" />
            </Link>
            <StatusPill tone={statusMeta.tone} dot className="sv-glass !text-ink shadow-float">
              {statusMeta.label}
            </StatusPill>
          </div>
          <button
            type="button"
            onClick={() => setRecenterSignal((value) => value + 1)}
            aria-label="Recentre map on delivery"
            className="pointer-events-auto sv-glass grid h-11 w-11 place-items-center rounded-full text-ink shadow-float transition active:scale-95"
          >
            <Icon name="crosshair" className="h-5 w-5" />
          </button>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-8 flex items-end justify-between gap-2 px-4">
          <div className="sv-glass flex items-center gap-2 rounded-2xl px-3 py-2 text-[0.76rem] font-bold text-ink shadow-float">
            <Icon name="clock" className="h-4 w-4 text-brand" />
            <span className="tnum">
              {routeData
                ? `${formatMinutes(routeData.durationMin)} · ${formatKm(routeData.distanceKm)}`
                : stage?.navigating
                  ? `ETA ${formatMinutes(order.etaMinutes)}`
                  : `${formatKm(order.deliveryDistanceKm)} delivery`}
            </span>
          </div>
          <div className="sv-glass flex items-center gap-1.5 rounded-2xl px-3 py-2 text-[0.7rem] font-semibold text-ink-soft shadow-float">
            <Icon
              name={routeLive === "live" ? "navigation" : "crosshair"}
              className={cx("h-3.5 w-3.5", routeLive === "live" ? "text-brand" : "text-warn")}
            />
            {stage?.navigating
              ? routeLive === "live"
                ? `Live route · ${locationSourceLabel}`
                : `Estimated route · ${locationSourceLabel}`
              : locationSourceLabel}
          </div>
        </div>
      </div>

      {/* Scrollable delivery sheet */}
      <div className="no-scrollbar relative -mt-5 flex-1 overflow-y-auto rounded-t-[1.9rem] border-t border-white/70 bg-canvas px-5 pb-7 pt-5">
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-line-strong" />

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[1.3rem] font-extrabold leading-tight tracking-tight text-ink">
              {stage?.headline ?? statusLabel(order.status)}
            </h1>
            <p className="mt-1.5 text-[0.86rem] leading-relaxed text-ink-soft">
              {stage?.detail ?? "This delivery is closed."}
            </p>
          </div>
          <span className="tnum shrink-0 rounded-full bg-surface px-3 py-1.5 text-[0.74rem] font-bold text-ink-soft shadow-card">
            #{order.code}
          </span>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 flex items-baseline justify-between text-[0.78rem]">
            <span className="font-semibold text-ink-soft">Delivery progress</span>
            <span className="tnum font-bold text-brand">{Math.round(order.progress * 100)}%</span>
          </div>
          <ProgressBar value={order.progress} label="Delivery progress" />
          <p className="mt-1.5 text-[0.72rem] text-ink-muted">
            Milestones: assigned 10% · picked up 60% · delivered 100%
          </p>
        </div>

        {/* Pickup */}
        <section className="sv-card mt-5 p-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-brand-tint text-brand">
              <Icon name="store" className="h-[1.15rem] w-[1.15rem]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Pickup</p>
              <p className="mt-0.5 truncate text-[0.98rem] font-bold text-ink">{order.restaurant.name}</p>
              <p className="mt-0.5 text-[0.8rem] leading-snug text-ink-soft">
                {order.restaurant.address}, {order.restaurant.area}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <a
                  href={`tel:${order.restaurant.phone.replace(/[^\d+]/g, "")}`}
                  className={buttonStyles({ variant: "secondary", size: "sm" })}
                >
                  <Icon name="phone" className="h-3.5 w-3.5" />
                  Call restaurant
                </a>
                <span className="tnum text-[0.72rem] text-ink-muted">
                  Ready in ~{order.restaurant.prepMinutes} min
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Drop */}
        <section className="sv-card mt-3 p-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-canvas-deep text-ink">
              <Icon name="pin" className="h-[1.15rem] w-[1.15rem]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Drop</p>
              <p className="mt-0.5 truncate text-[0.98rem] font-bold text-ink">{order.customer.area}</p>
              <p className="mt-0.5 text-[0.8rem] leading-snug text-ink-soft">{order.customer.address}</p>
              {order.customer.notes ? (
                <p className="mt-2 flex items-start gap-2 rounded-xl bg-warn-soft px-3 py-2 text-[0.78rem] leading-snug text-warn">
                  <Icon name="message" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {order.customer.notes}
                </p>
              ) : null}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <a
                  href={`tel:${order.customer.phone}`}
                  className={buttonStyles({ variant: "secondary", size: "sm" })}
                  onClick={() => {
                    if (!order.acceptedAt) return;
                  }}
                >
                  <Icon name="phone" className="h-3.5 w-3.5" />
                  Call customer
                </a>
                <span className="tnum text-[0.72rem] text-ink-muted">{order.customer.phoneMasked}</span>
              </div>
            </div>
          </div>
        </section>

        {/* Payment + earnings */}
        <section className="mt-3 grid grid-cols-2 gap-3">
          <div className="sv-card p-4">
            <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Payment</p>
            <p className="mt-1.5 text-[0.95rem] font-bold text-ink">
              {order.payment.method === "cod" ? "Cash on delivery" : "Prepaid"}
            </p>
            <p className="tnum mt-1 text-[0.78rem] text-ink-soft">
              {order.payment.method === "cod"
                ? `Collect ${formatPaise(order.payment.codPaise)}`
                : "Nothing to collect"}
            </p>
          </div>
          <div className="sv-card p-4">
            <p className="text-[0.62rem] font-bold uppercase tracking-[0.14em] text-ink-muted">You earn</p>
            <p className="tnum mt-1.5 text-[0.95rem] font-bold text-ink">
              {formatPaise(order.earnings.totalPaise)}
            </p>
            <p className="tnum mt-1 text-[0.78rem] text-ink-soft">
              {formatKm(order.deliveryDistanceKm)} ride
              {order.earnings.tipPaise > 0 ? ` · incl. ${formatPaise(order.earnings.tipPaise)} tip` : ""}
            </p>
          </div>
        </section>

        {/* Timeline */}
        <section className="sv-card mt-3 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[0.92rem] font-bold tracking-tight text-ink">Delivery progress</h2>
            <span className="text-[0.72rem] font-semibold text-ink-muted">
              {timeline.filter((step) => step.state === "done").length} of {timeline.length} done
            </span>
          </div>
          <ol className="space-y-0">
            {timeline.map((step, index) => {
              const isLast = index === timeline.length - 1;
              return (
                <li key={step.key} className="flex gap-3">
                  <div className="flex w-5 flex-none flex-col items-center">
                    <span
                      className={cx(
                        "grid h-5 w-5 place-items-center rounded-full border-2 transition-colors",
                        step.state === "done"
                          ? "border-brand bg-brand text-white"
                          : step.state === "active"
                            ? "border-brand bg-surface text-brand"
                            : "border-line-strong bg-surface text-transparent",
                      )}
                    >
                      {step.state === "done" ? (
                        <Icon name="check" className="h-3 w-3" strokeWidth={2.6} />
                      ) : step.state === "active" ? (
                        <span className="h-2 w-2 animate-pulse rounded-full bg-brand" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />
                      )}
                    </span>
                    {!isLast ? (
                      <span
                        className={cx(
                          "my-0.5 w-0.5 flex-1 rounded-full",
                          step.state === "done" ? "bg-brand/40" : "bg-line",
                        )}
                      />
                    ) : null}
                  </div>
                  <div className={cx("flex flex-1 items-start justify-between gap-3", isLast ? "pb-0" : "pb-4")}>
                    <p
                      className={cx(
                        "text-[0.85rem] leading-snug",
                        step.state === "upcoming" ? "text-ink-muted" : "font-semibold text-ink",
                      )}
                    >
                      {step.label}
                    </p>
                    <span className="tnum shrink-0 text-[0.72rem] text-ink-muted">
                      {step.state === "upcoming" ? "—" : formatTime(step.at)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {/* Help */}
        <section className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setIssueOpen(true)}
            className={buttonStyles({ variant: "secondary", size: "sm", className: "flex-1" })}
          >
            <Icon name="flag" className="h-3.5 w-3.5" />
            Report an issue
          </button>
          <Link href="/rider/" className={buttonStyles({ variant: "secondary", size: "sm", className: "flex-1" })}>
            <Icon name="headset" className="h-3.5 w-3.5" />
            Contact support
          </Link>
        </section>

        <p className="mt-4 text-[0.72rem] leading-snug text-ink-muted">
          Accepted {formatDayTime(order.acceptedAt)} · Offered {formatDayTime(order.offeredAt)}
          {order.promisedAt ? ` · Promised by ${formatTime(order.promisedAt)}` : ""}
        </p>
      </div>

      {/* Pinned primary action */}
      <div className="flex-none border-t border-line/70 bg-surface/95 px-5 pb-[max(0.9rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl">
        {stage?.primary ? (
          <div className="flex gap-2.5">
            {stage.navigating && navigationTarget ? (
              <Button variant="secondary" size="lg" className="flex-1" onClick={openExternalNavigation}>
                <Icon name="navigation" className="h-4 w-4" />
                Navigate
              </Button>
            ) : null}
            <Button
              size="lg"
              className={stage.navigating ? "flex-[1.5]" : "flex-1"}
              loading={busyAction === stage.primary.action}
              disabled={busyAction !== null}
              onClick={() => void submitAction(stage.primary!.action)}
            >
              {busyAction === stage.primary.action ? stage.primary.busyLabel : stage.primary.label}
            </Button>
          </div>
        ) : (
          <Link href="/rider/" className={buttonStyles({ size: "lg", fullWidth: true })}>
            Back to home
            <Icon name="arrowRight" className="h-4 w-4" />
          </Link>
        )}
      </div>

      {/* Report issue sheet */}
      <Sheet
        open={issueOpen}
        onClose={() => (issueBusy ? undefined : setIssueOpen(false))}
        title="Report an issue"
        subtitle={`Delivery #${order.code}. Tell us what's happening and we'll help right away.`}
        dismissible={!issueBusy}
      >
        <div className="space-y-2">
          {SUPPORT_ISSUE_CATEGORIES.map((category) => {
            const selected = issueCategory === category;
            return (
              <button
                key={category}
                type="button"
                onClick={() => setIssueCategory(category)}
                className={cx(
                  "flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-[0.87rem] font-semibold transition",
                  selected
                    ? "border-brand bg-brand-tint text-brand"
                    : "border-line-strong bg-surface text-ink",
                )}
                aria-pressed={selected}
              >
                {category}
                {selected ? <Icon name="check" className="h-4 w-4" strokeWidth={2.4} /> : null}
              </button>
            );
          })}
        </div>
        <TextAreaField
          label="Add details (optional)"
          className="mt-4"
          rows={3}
          maxLength={500}
          placeholder="For example: gate is locked, customer isn't answering, kitchen is running late…"
          value={issueMessage}
          onChange={(event) => setIssueMessage(event.target.value)}
        />
        <div className="mt-4 space-y-2.5">
          <Button fullWidth onClick={() => void submitIssue(false)} loading={issueBusy === "report"} disabled={issueBusy !== null}>
            {issueBusy === "report" ? "Sending…" : "Submit report"}
          </Button>
          {canCancel ? (
            <Button
              variant="secondary"
              fullWidth
              onClick={() => {
                setIssueOpen(false);
                setConfirmCancel(true);
              }}
              disabled={issueBusy !== null}
            >
              Cancel this delivery
            </Button>
          ) : (
            <p className="rounded-2xl bg-canvas-deep px-4 py-3 text-[0.78rem] leading-snug text-ink-soft">
              Deliveries can&apos;t be cancelled after pickup. Raise a report and rider care will help you finish it
              safely.
            </p>
          )}
        </div>
      </Sheet>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this delivery?"
        description="The order goes back to dispatch and you won't be paid for it. Repeated cancellations affect your acceptance rate."
        confirmLabel={issueBusy === "cancel" ? "Cancelling…" : "Cancel delivery"}
        cancelLabel="Keep delivery"
        tone="danger"
        loading={issueBusy === "cancel"}
        onConfirm={() => void submitIssue(true)}
        onCancel={() => setConfirmCancel(false)}
      />

      {/* Completion confirmation */}
      <Sheet
        open={completed !== null}
        onClose={() => {
          setCompleted(null);
          router.push("/rider/");
        }}
        title="Delivery completed"
        subtitle="Nice work. The earnings are already in your balance."
      >
        {completed ? (
          <>
            <div className="rounded-[1.4rem] bg-brand-tint p-5 text-center">
              <p className="text-[0.68rem] font-bold uppercase tracking-[0.16em] text-brand/70">You earned</p>
              <p className="tnum mt-1.5 text-[2.1rem] font-extrabold leading-none tracking-tight text-brand">
                {formatPaise(completed.earnings.totalPaise)}
              </p>
              <p className="mt-2 text-[0.8rem] text-brand/80">
                {completed.restaurant.name} → {completed.customer.area}
              </p>
            </div>
            <dl className="mt-4 space-y-2 text-[0.85rem]">
              <Row label="Base fare" value={formatPaise(completed.earnings.basePaise)} />
              <Row label="Distance pay" value={formatPaise(completed.earnings.distancePaise)} />
              {completed.earnings.tipPaise > 0 ? (
                <Row label="Customer tip" value={formatPaise(completed.earnings.tipPaise)} />
              ) : null}
              {completed.earnings.incentivePaise > 0 ? (
                <Row label="Daily incentive" value={formatPaise(completed.earnings.incentivePaise)} />
              ) : null}
            </dl>
            <Button
              size="lg"
              fullWidth
              className="mt-5"
              onClick={() => {
                setCompleted(null);
                router.push("/rider/");
              }}
            >
              Back to home
              <Icon name="arrowRight" className="h-4 w-4" />
            </Button>
          </>
        ) : null}
      </Sheet>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line/70 pb-2 last:border-b-0">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="tnum font-semibold text-ink">{value}</dd>
    </div>
  );
}

function DeliverySkeleton() {
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <Skeleton className="h-[42dvh] min-h-[250px] w-full rounded-none" />
      <div className="relative -mt-5 flex-1 space-y-4 rounded-t-[1.9rem] bg-canvas px-5 pt-6">
        <Skeleton className="h-6 w-52" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-2 w-full rounded-full" />
        <Skeleton className="h-28 rounded-[1.4rem]" />
        <Skeleton className="h-32 rounded-[1.4rem]" />
        <Skeleton className="h-40 rounded-[1.4rem]" />
      </div>
    </div>
  );
}
