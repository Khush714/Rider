"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { ApiRequestError, apiRequest, useRiderState, type LiveLocation } from "@/components/rider-v2/providers";
import {
  Avatar,
  Card,
  ConfirmDialog,
  ErrorState,
  ProgressBar,
  SectionHeading,
  Skeleton,
  StatusPill,
  Toggle,
  buttonStyles,
  cx,
  useToast,
} from "@/components/rider-v2/ui";
import { Icon, SavourMark, type IconName } from "@/components/rider-v2/icons";
import { MiniBars } from "@/components/rider-v2/charts";
import { formatDayTime, formatDurationSeconds, formatKm, formatMinutes, formatPaise } from "@/lib/redesign/format";
import { getStageView, type OrderDTO } from "@/lib/redesign/order-config";
import type { RiderDTO, StatsDTO } from "@/lib/redesign/types";

function greetingForNow(): string {
  const hour = Number(
    new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }),
  );
  if (hour < 5) return "Working late";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export default function HomePage() {
  const { state, error, isLoading, refresh, geo, networkOnline } = useRiderState();
  const toast = useToast();
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [toggling, setToggling] = useState(false);

  const applyAvailability = useCallback(
    async (online: boolean) => {
      setToggling(true);
      try {
        await apiRequest("/api/rider-compat/rider/availability", {
          method: "POST",
          body: JSON.stringify({ online }),
        });
        await refresh();
        toast(
          online
            ? {
                tone: "success",
                title: "You're online",
                message: "We'll send delivery requests as soon as one is available near you.",
              }
            : {
                tone: "info",
                title: "You're offline",
                message: "You won't receive delivery requests until you go back online.",
              },
        );
      } catch (requestError) {
        const err = requestError as ApiRequestError;
        toast({
          tone: "error",
          title: online ? "Couldn't go online" : "Couldn't go offline",
          message: err.message,
        });
        await refresh();
      } finally {
        setToggling(false);
        setConfirmOffline(false);
      }
    },
    [refresh, toast],
  );

  const handleToggle = useCallback(
    (next: boolean) => {
      if (next) {
        void applyAvailability(true);
      } else {
        setConfirmOffline(true);
      }
    },
    [applyAvailability],
  );

  if (isLoading && !state) return <HomeSkeleton />;
  if (error && !state) {
    return (
      <div className="px-5 pt-[max(1.5rem,env(safe-area-inset-top))]">
        <ErrorState
          title="We couldn't load your dashboard"
          description={error.message}
          onRetry={() => void refresh()}
        />
      </div>
    );
  }
  if (!state) return <HomeSkeleton />;

  const { rider, stats, activeOrder } = state;
  const firstName = rider.fullName.split(" ")[0] ?? rider.fullName;

  return (
    <>
      <header className="sv-glass sticky top-0 z-30 border-b border-line/60 px-5 pb-4 pt-[max(0.9rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3">
          <SavourMark className="h-10 w-10 shrink-0 rounded-[0.8rem]" />
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline gap-1.5 text-[1.05rem] font-extrabold leading-none tracking-tight text-ink">
              Savour
              <span className="text-[0.58rem] font-bold uppercase tracking-[0.18em] text-ink-muted">Partner</span>
            </p>
            <p className="mt-1 truncate text-[0.8rem] text-ink-soft">
              {greetingForNow()}, {firstName}
            </p>
          </div>
          <Link
            href="/rider/"
            aria-label={`Notifications${state.unreadNotifications ? `, ${state.unreadNotifications} unread` : ""}`}
            className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line-strong bg-surface text-ink transition active:scale-95"
          >
            <Icon name="bell" className="h-5 w-5" />
            {state.unreadNotifications > 0 ? (
              <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-danger px-1 text-[0.62rem] font-bold leading-none text-white">
                {state.unreadNotifications > 9 ? "9+" : state.unreadNotifications}
              </span>
            ) : null}
          </Link>
          <Link href="/rider/" aria-label="Open profile" className="shrink-0">
            <Avatar name={rider.fullName} />
          </Link>
        </div>
      </header>

      <div className="space-y-6 px-5 pb-6 pt-5">
        {activeOrder ? (
          <ActiveDeliveryCard order={activeOrder} />
        ) : (
          <AvailabilityCard
            rider={rider}
            geo={geo}
            networkOnline={networkOnline}
            toggling={toggling}
            onToggle={handleToggle}
          />
        )}

        <EarningsCard stats={stats} />

        <section>
          <SectionHeading
            title="Your performance"
            action={
              <Link href="/rider/" className="flex items-center gap-1 text-[0.78rem] font-semibold text-brand">
                History
                <Icon name="chevronRight" className="h-3.5 w-3.5" />
              </Link>
            }
          />
          <PerformanceCard stats={stats} />
        </section>

        <section>
          <SectionHeading title="Quick actions" />
          <QuickActions />
        </section>

        <p className="flex items-start gap-2 rounded-2xl bg-canvas-deep/70 px-4 py-3 text-[0.74rem] leading-snug text-ink-soft">
          <Icon name="shield" className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
          Ride safe. Pull over and stop before accepting a request, calling a customer or updating a delivery.
        </p>
      </div>

      <ConfirmDialog
        open={confirmOffline}
        title="Go offline?"
        description="You'll stop receiving new delivery requests until you go back online. Any delivery you're already on must be completed first."
        confirmLabel={toggling ? "Going offline…" : "Go offline"}
        cancelLabel="Stay online"
        loading={toggling}
        onConfirm={() => void applyAvailability(false)}
        onCancel={() => setConfirmOffline(false)}
      />
    </>
  );
}

/* --------------------------------------------------------------- home parts */

function geoLabel(geo: LiveLocation): string {
  switch (geo.status) {
    case "granted":
      return "Live location on";
    case "denied":
      return "Location permission off";
    case "unavailable":
      return "GPS unavailable";
    case "requesting":
      return "Locating…";
    default:
      return "Location not shared";
  }
}

function DarkChip({ icon, label }: { icon: IconName; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-2.5 py-1.5 text-[0.72rem] font-semibold text-white/90">
      <Icon name={icon} className="h-3.5 w-3.5" />
      {label}
    </span>
  );
}

function LightChip({ icon, label }: { icon: IconName; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-canvas-deep px-2.5 py-1.5 text-[0.72rem] font-semibold text-ink-soft">
      <Icon name={icon} className="h-3.5 w-3.5" />
      {label}
    </span>
  );
}

function AvailabilityCard({
  rider,
  geo,
  networkOnline,
  toggling,
  onToggle,
}: {
  rider: RiderDTO;
  geo: LiveLocation;
  networkOnline: boolean;
  toggling: boolean;
  onToggle: (next: boolean) => void;
}) {
  if (rider.isOnline) {
    return (
      <section
        className="animate-fade-up overflow-hidden rounded-[1.75rem] p-5 text-white shadow-[0_26px_52px_-30px_rgba(14,74,58,0.95)]"
        style={{
          background: "radial-gradient(130% 120% at 0% 0%, #1a6350 0%, #0e4a3a 52%, #0a3a2d 100%)",
        }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/70" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-white" />
              </span>
              <p className="text-[0.66rem] font-bold uppercase tracking-[0.16em] text-white/70">Availability</p>
            </div>
            <h2 className="mt-2 text-[1.65rem] font-extrabold leading-none tracking-tight">You&apos;re online</h2>
            <p className="mt-2 max-w-[15rem] text-[0.86rem] leading-snug text-white/75">
              Looking for deliveries near {rider.zone}. Requests arrive automatically — keep the app open.
            </p>
          </div>
          <Toggle
            checked
            onChange={onToggle}
            label="Go offline"
            size="lg"
            tone="dark"
            busy={toggling}
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <DarkChip icon="crosshair" label={geoLabel(geo)} />
          <DarkChip icon={networkOnline ? "shield" : "wifiOff"} label={networkOnline ? "Connected" : "No network"} />
          <DarkChip icon="bolt" label="Accepting deliveries" />
        </div>
      </section>
    );
  }

  return (
    <Card className="animate-fade-up">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-ink-muted" />
            <p className="text-[0.66rem] font-bold uppercase tracking-[0.16em] text-ink-muted">Availability</p>
          </div>
          <h2 className="mt-2 text-[1.6rem] font-extrabold leading-none tracking-tight text-ink">
            You&apos;re offline
          </h2>
          <p className="mt-2 max-w-[15rem] text-[0.86rem] leading-snug text-ink-soft">
            Go online to receive delivery requests in {rider.zone}. Take a break whenever you need one.
          </p>
        </div>
        <Toggle checked={false} onChange={onToggle} label="Go online" size="lg" busy={toggling} />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <LightChip icon="bike" label="Not receiving orders" />
        <LightChip icon="crosshair" label={geoLabel(geo)} />
      </div>
      {geo.status === "denied" || geo.status === "unavailable" ? (
        <p className="mt-3 flex items-start gap-2 rounded-2xl bg-warn-soft px-3.5 py-2.5 text-[0.78rem] leading-snug text-warn">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          {geo.error ?? "Turn on location so dispatch can match you with nearby deliveries."}
        </p>
      ) : null}
    </Card>
  );
}

function ActiveDeliveryCard({ order }: { order: OrderDTO }) {
  const stage = getStageView(order);
  return (
    <Card className="animate-fade-up border-brand/20">
      <div className="flex items-center justify-between gap-3">
        <StatusPill tone="brand" dot>
          On delivery
        </StatusPill>
        <span className="tnum text-[0.74rem] font-semibold text-ink-muted">#{order.code}</span>
      </div>

      <div className="mt-3.5">
        <p className="truncate text-[1.08rem] font-bold leading-tight tracking-tight text-ink">
          {order.restaurant.name}
        </p>
        <p className="mt-1 flex items-center gap-1.5 text-[0.85rem] text-ink-soft">
          <span className="truncate">{order.restaurant.area}</span>
          <Icon name="arrowRight" className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-semibold text-ink">{order.customer.area}</span>
        </p>
      </div>

      <div className="mt-4">
        <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[0.8rem]">
          <span className="truncate font-semibold text-ink">{stage.headline}</span>
          <span className="tnum shrink-0 font-bold text-brand">{Math.round(order.progress * 100)}%</span>
        </div>
        <ProgressBar value={order.progress} label="Delivery progress" />
      </div>

      <div className="mt-3.5 flex flex-wrap gap-2">
        <LightChip icon="clock" label={`ETA ${formatMinutes(order.etaMinutes)}`} />
        <LightChip icon="navigation" label={formatKm(order.deliveryDistanceKm)} />
        {order.payment.method === "cod" ? (
          <LightChip icon="cash" label={`Collect ${formatPaise(order.payment.codPaise)}`} />
        ) : null}
      </div>

      <Link href={`/rider/delivery/${order.id}`} className={buttonStyles({ size: "lg", fullWidth: true, className: "mt-4" })}>
        {stage.primary ? "Continue delivery" : "Open delivery"}
        <Icon name="arrowRight" className="h-4 w-4" />
      </Link>

      <p className="mt-3 text-[0.74rem] leading-snug text-ink-muted">
        {stage.primary ? `Next: ${stage.primary.label}` : "Delivery completed"}
        {order.acceptedAt ? ` · Accepted ${formatDayTime(order.acceptedAt)}` : ""}
      </p>
    </Card>
  );
}

function EarningsCard({ stats }: { stats: StatsDTO }) {
  const weekTotal = stats.weeklySeries.reduce((sum, point) => sum + point.earningsPaise, 0);
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[0.66rem] font-bold uppercase tracking-[0.16em] text-ink-muted">
            Today&apos;s earnings
          </p>
          <p className="tnum mt-1 text-[2.1rem] font-extrabold leading-none tracking-tight text-ink">
            {formatPaise(stats.today.earningsPaise)}
          </p>
          <p className="mt-2 text-[0.82rem] text-ink-soft">
            <span className="tnum font-semibold text-ink">{stats.today.deliveries}</span> deliveries ·{" "}
            <span className="tnum font-semibold text-ink">
              {formatDurationSeconds(stats.today.onlineSeconds)}
            </span>{" "}
            online
          </p>
        </div>
        <Link
          href="/rider/"
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-tint px-3 py-2 text-[0.78rem] font-bold text-brand transition active:scale-95"
        >
          Earnings
          <Icon name="chevronRight" className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line/80 pt-4">
        <MiniStat label="This week" value={formatPaise(stats.week.earningsPaise)} />
        <MiniStat label="Week jobs" value={String(stats.week.deliveries)} />
        <MiniStat label="Available" value={formatPaise(stats.availablePaise)} />
      </div>

      <div className="mt-4 rounded-2xl bg-ink px-4 py-3.5 text-white">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[0.66rem] font-bold uppercase tracking-[0.14em] text-white/55">Last 7 days</p>
          <p className="tnum text-[0.8rem] font-semibold text-white/85">{formatPaise(weekTotal)}</p>
        </div>
        <MiniBars
          className="mt-3"
          data={stats.weeklySeries.map((point) => ({ label: point.label, value: point.earningsPaise }))}
        />
      </div>
    </Card>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[0.62rem] font-bold uppercase tracking-[0.12em] text-ink-muted">{label}</p>
      <p className="tnum mt-1 text-[0.95rem] font-extrabold leading-none tracking-tight text-ink">{value}</p>
    </div>
  );
}

function PerformanceCard({ stats }: { stats: StatsDTO }) {
  const rate = (value: number | null) => (value == null ? "—" : `${value}%`);
  return (
    <div className="grid grid-cols-2 gap-3">
      <StatTile
        icon="package"
        label="Total deliveries"
        value={stats.lifetime.deliveries.toLocaleString("en-IN")}
        hint="All time on Savour"
      />
      <StatTile
        icon="star"
        label="Rating"
        value={stats.lifetime.rating.toFixed(2)}
        hint={`${stats.lifetime.ratingCount.toLocaleString("en-IN")} customer ratings`}
      />
      <StatTile
        icon="check"
        label="Acceptance"
        value={rate(stats.acceptanceRate)}
        hint={stats.acceptanceRate == null ? "No requests yet" : "Last 30 days"}
      />
      <StatTile
        icon="clock"
        label="On-time"
        value={rate(stats.onTimeRate)}
        hint={stats.onTimeRate == null ? "No deliveries yet" : "Last 30 days"}
      />
    </div>
  );
}

function StatTile({
  icon,
  label,
  value,
  hint,
}: {
  icon: IconName;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-[1.4rem] border border-line/80 bg-surface p-4 shadow-card">
      <div className="flex items-center gap-1.5 text-ink-muted">
        <Icon name={icon} className="h-3.5 w-3.5" />
        <p className="text-[0.64rem] font-bold uppercase tracking-[0.12em]">{label}</p>
      </div>
      <p className="tnum mt-2 text-[1.25rem] font-extrabold leading-none tracking-tight text-ink">{value}</p>
      {hint ? <p className="mt-1.5 text-[0.72rem] leading-snug text-ink-muted">{hint}</p> : null}
    </div>
  );
}

function QuickActions() {
  const actions: { href: string; label: string; icon: IconName; tone: string }[] = [
    { href: "/rider/earnings", label: "Earnings", icon: "wallet", tone: "bg-brand-tint text-brand" },
    { href: "/rider/cash", label: "Cash", icon: "cash", tone: "bg-accent-soft text-warn" },
    { href: "/rider/deliveries", label: "History", icon: "receipt", tone: "bg-accent-soft text-warn" },
    { href: "/rider/support", label: "Support", icon: "headset", tone: "bg-info-soft text-info" },
    { href: "/rider/profile", label: "Profile", icon: "user", tone: "bg-canvas-deep text-ink-soft" },
  ];
  return (
    <div className="grid grid-cols-5 gap-2">
      {actions.map((action) => (
        <Link
          key={action.href}
          href={action.href}
          className="flex flex-col items-center gap-2 rounded-[1.4rem] border border-line/80 bg-surface px-2 py-3.5 shadow-card transition active:scale-[0.97]"
        >
          <span className={cx("grid h-10 w-10 place-items-center rounded-2xl", action.tone)}>
            <Icon name={action.icon} className="h-[1.15rem] w-[1.15rem]" />
          </span>
          <span className="text-[0.74rem] font-semibold text-ink">{action.label}</span>
        </Link>
      ))}
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="px-5 pt-[max(0.9rem,env(safe-area-inset-top))]">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-[0.8rem]" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-36" />
        </div>
        <Skeleton className="h-11 w-11 rounded-full" />
        <Skeleton className="h-11 w-11 rounded-full" />
      </div>
      <Skeleton className="mt-6 h-[13.5rem] rounded-[1.75rem]" />
      <div className="sv-card mt-5 space-y-4 p-5">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-3 w-52" />
        <div className="grid grid-cols-3 gap-3 pt-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
        <Skeleton className="h-24 rounded-2xl" />
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Skeleton className="h-24 rounded-[1.4rem]" />
        <Skeleton className="h-24 rounded-[1.4rem]" />
        <Skeleton className="h-24 rounded-[1.4rem]" />
        <Skeleton className="h-24 rounded-[1.4rem]" />
      </div>
    </div>
  );
}
