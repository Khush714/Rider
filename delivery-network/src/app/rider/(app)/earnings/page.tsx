"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ApiRequestError, apiRequest, useRiderState } from "@/components/rider-v2/providers";
import { BarChart } from "@/components/rider-v2/charts";
import {
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  PageHeader,
  SectionHeading,
  SegmentedControl,
  Skeleton,
  StatusPill,
  buttonStyles,
  useToast,
} from "@/components/rider-v2/ui";
import { Icon } from "@/components/rider-v2/icons";
import { formatDayTime, formatPaise } from "@/lib/redesign/format";
import type { EarningsDTO } from "@/lib/redesign/types";

function payoutStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case "requested": return "Awaiting approval";
    case "approved": return "Approved";
    case "processing": return "Processing";
    case "paid": return "Paid";
    case "rejected": return "Rejected";
    case "failed": return "Failed";
    default: return status;
  }
}

function payoutStatusTone(status: string): "neutral" | "info" | "success" | "warn" | "danger" {
  switch (status.toLowerCase()) {
    case "requested": return "warn";
    case "approved": return "info";
    case "processing": return "info";
    case "paid": return "success";
    case "rejected": return "danger";
    case "failed": return "danger";
    default: return "neutral";
  }
}

async function fetcher(url: string): Promise<EarningsDTO> {
  return apiRequest<EarningsDTO>(url);
}

export default function EarningsPage() {
  const [range, setRange] = useState<"week" | "month">("week");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [payoutBusy, setPayoutBusy] = useState(false);
  const { refresh } = useRiderState();
  const toast = useToast();

  const { data, error, isLoading, mutate } = useSWR<EarningsDTO>(
    `/api/rider-compat/earnings?range=${range}`,
    fetcher,
    { refreshInterval: 15_000, revalidateOnFocus: true, keepPreviousData: true, shouldRetryOnError: false },
  );

  const requestPayout = async () => {
    if (payoutBusy) return;
    setPayoutBusy(true);
    try {
      const result = await apiRequest<{ payout: { amountPaise: number; reference: string }; state: EarningsDTO }>(
        "/api/rider-compat/payouts",
        { method: "POST" },
      );
      await Promise.all([mutate(result.state, { revalidate: true }), refresh()]);
      toast({
        tone: "success",
        title: "Payout requested",
        message: `${formatPaise(result.payout.amountPaise)} payout request submitted for review. Reference ${result.payout.reference}.`,
      });
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't request the payout", message: err.message });
      await mutate();
    } finally {
      setPayoutBusy(false);
      setConfirmOpen(false);
    }
  };

  const seriesTotal = data?.series.reduce((sum, point) => sum + point.earningsPaise, 0) ?? 0;
  const canRequestPayout =
    Boolean(data) &&
    !data?.pendingPayout &&
    (data?.summary.availablePaise ?? 0) >= (data?.minPayoutPaise ?? 10000);

  return (
    <>
      <PageHeader title="Earnings" subtitle="Every rupee you've earned on Savour" />

      {isLoading && !data ? (
        <div className="space-y-4 px-5 pt-5">
          <Skeleton className="h-48 rounded-[1.75rem]" />
          <div className="grid grid-cols-3 gap-3">
            <Skeleton className="h-24 rounded-[1.4rem]" />
            <Skeleton className="h-24 rounded-[1.4rem]" />
            <Skeleton className="h-24 rounded-[1.4rem]" />
          </div>
          <Skeleton className="h-56 rounded-[1.75rem]" />
          <Skeleton className="h-48 rounded-[1.75rem]" />
        </div>
      ) : error && !data ? (
        <ErrorState
          title="We couldn't load your earnings"
          description={(error as ApiRequestError).message}
          onRetry={() => void mutate()}
        />
      ) : data ? (
        <div className="space-y-6 px-5 pt-5">
          {/* Balance */}
          <section
            className="animate-fade-up overflow-hidden rounded-[1.75rem] p-5 text-white shadow-[0_26px_52px_-30px_rgba(14,74,58,0.95)]"
            style={{
              background: "radial-gradient(130% 120% at 0% 0%, #1a6350 0%, #0e4a3a 52%, #0a3a2d 100%)",
            }}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[0.66rem] font-bold uppercase tracking-[0.16em] text-white/65">
                  Available balance
                </p>
                <p className="tnum mt-1.5 text-[2.3rem] font-extrabold leading-none tracking-tight">
                  {formatPaise(data.summary.availablePaise)}
                </p>
                <p className="mt-2 max-w-[15rem] text-[0.8rem] leading-snug text-white/70">
                  {data.pendingPayout
                    ? "Your payout request is awaiting review. Bank transfer follows approval."
                    : data.summary.availablePaise > 0
                      ? "Request a payout once your available balance reaches the minimum."
                      : "Available balance grows with every completed delivery."}
                </p>
              </div>
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white/12">
                <Icon name="wallet" className="h-5 w-5" />
              </span>
            </div>

            {data.pendingPayout ? (
              <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-white/12 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-[0.78rem] font-semibold">Payout request</p>
                  <p className="tnum truncate text-[0.72rem] text-white/70">
                    {formatPaise(data.pendingPayout.amountPaise)} · {data.pendingPayout.reference}
                  </p>
                </div>
                <StatusPill tone={payoutStatusTone(data.pendingPayout.status)}>{payoutStatusLabel(data.pendingPayout.status)}</StatusPill>
              </div>
            ) : (
              <Button
                variant="secondary"
                size="md"
                fullWidth
                className="mt-4 border-white/25 bg-white/12 text-white hover:bg-white/20"
                disabled={!canRequestPayout}
                onClick={() => setConfirmOpen(true)}
              >
                <Icon name="cash" className="h-4 w-4" />
                {canRequestPayout
                  ? `Request payout · ${formatPaise(data.summary.availablePaise)}`
                  : `Minimum payout ${formatPaise(data.minPayoutPaise)}`}
              </Button>
            )}
          </section>

          {/* Period summary */}
          <div className="grid grid-cols-3 gap-3">
            <PeriodTile
              label="Today"
              amount={data.summary.todayPaise}
              meta={`${data.summary.todayDeliveries} jobs`}
            />
            <PeriodTile
              label="This week"
              amount={data.summary.weekPaise}
              meta={`${data.summary.weekDeliveries} jobs`}
            />
            <PeriodTile
              label="This month"
              amount={data.summary.monthPaise}
              meta={`${data.summary.monthDeliveries} jobs`}
            />
          </div>

          {/* Trend + breakdown */}
          <section>
            <div className="mb-3 flex items-end justify-between gap-3 px-1">
              <h2 className="text-[0.95rem] font-bold tracking-tight text-ink">
                {range === "week" ? "Last 7 days" : "Last 30 days"}
              </h2>
              <SegmentedControl<"week" | "month">
                size="sm"
                value={range}
                onChange={setRange}
                options={[
                  { value: "week", label: "7 days" },
                  { value: "month", label: "30 days" },
                ]}
              />
            </div>
            <Card>
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <p className="text-[0.64rem] font-bold uppercase tracking-[0.14em] text-ink-muted">
                    Earned in this window
                  </p>
                  <p className="tnum mt-1 text-[1.5rem] font-extrabold leading-none tracking-tight text-ink">
                    {formatPaise(seriesTotal)}
                  </p>
                </div>
                <p className="text-[0.74rem] text-ink-soft">
                  {data.series.reduce((sum, point) => sum + point.deliveries, 0)} deliveries
                </p>
              </div>
              <div className="mt-5">
                <BarChart
                  data={data.series.map((point) => ({
                    label: point.label,
                    value: point.earningsPaise,
                  }))}
                />
              </div>

              <dl className="mt-5 space-y-2.5 border-t border-line/80 pt-4 text-[0.86rem]">
                <BreakdownRow label="Base fare" value={data.breakdown.basePaise} />
                <BreakdownRow label="Distance pay" value={data.breakdown.distancePaise} />
                <BreakdownRow label="Customer tips" value={data.breakdown.tipPaise} />
                <BreakdownRow label="Incentives" value={data.breakdown.incentivePaise} />
                <div className="flex items-center justify-between gap-3 border-t border-line/80 pt-2.5">
                  <dt className="font-bold text-ink">Total</dt>
                  <dd className="tnum text-[1rem] font-extrabold text-ink">
                    {formatPaise(data.breakdown.totalPaise)}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-[0.72rem] leading-snug text-ink-muted">
                Breakdown covers {range === "week" ? "this week" : "this month"}. Daily incentive unlocks every 3rd
                completed delivery of the day.
              </p>
            </Card>
          </section>

          {/* Payout history */}
          <section>
            <SectionHeading title="Payout history" />
            {data.payouts.length === 0 ? (
              <Card className="py-8 text-center">
                <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-brand-tint text-brand">
                  <Icon name="receipt" className="h-5 w-5" />
                </span>
                <p className="mt-3 text-[0.92rem] font-bold text-ink">No payouts yet</p>
                <p className="mx-auto mt-1 max-w-[18rem] text-[0.82rem] leading-relaxed text-ink-soft">
                  Weekly settlements and any payout you request will show up here with their reference number.
                </p>
              </Card>
            ) : (
              <ul className="space-y-3">
                {data.payouts.map((payout) => (
                  <li
                    key={payout.id}
                    className="flex items-center gap-3.5 rounded-[1.4rem] border border-line/80 bg-surface p-4 shadow-card"
                  >
                    <span
                      className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl ${
                        payout.status === "paid" ? "bg-success-soft text-success" : "bg-info-soft text-info"
                      }`}
                    >
                      <Icon name={payout.status === "paid" ? "check" : "clock"} className="h-5 w-5" strokeWidth={2} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="tnum text-[0.95rem] font-extrabold text-ink">
                        {formatPaise(payout.amountPaise)}
                      </p>
                      <p className="mt-0.5 truncate text-[0.76rem] text-ink-soft">
                        {payout.status === "paid"
                          ? `Settled ${formatDayTime(payout.paidAt ?? payout.createdAt)}`
                          : `${payoutStatusLabel(payout.status)} · requested ${formatDayTime(payout.createdAt)}`}
                      </p>
                      <p className="tnum mt-0.5 truncate text-[0.7rem] text-ink-muted">
                        {payout.reference} · {payout.note ?? "Bank transfer"}
                      </p>
                    </div>
                    <StatusPill tone={payoutStatusTone(payout.status)}>
                      {payoutStatusLabel(payout.status)}
                    </StatusPill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Link
            href="/rider/"
            className={buttonStyles({ variant: "secondary", fullWidth: true, className: "mb-4" })}
          >
            <Icon name="receipt" className="h-4 w-4" />
            View individual delivery earnings
          </Link>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title="Request payout?"
        description={
          data
            ? `${formatPaise(data.summary.availablePaise)} will be submitted for payout review. You cannot request another payout while this request is open.`
            : ""
        }
        confirmLabel={payoutBusy ? "Requesting…" : "Request payout"}
        cancelLabel="Not now"
        loading={payoutBusy}
        onConfirm={() => void requestPayout()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

function PeriodTile({ label, amount, meta }: { label: string; amount: number; meta: string }) {
  return (
    <div className="rounded-[1.4rem] border border-line/80 bg-surface p-4 shadow-card">
      <p className="text-[0.62rem] font-bold uppercase tracking-[0.12em] text-ink-muted">{label}</p>
      <p className="tnum mt-2 text-[1.02rem] font-extrabold leading-none tracking-tight text-ink">
        {formatPaise(amount)}
      </p>
      <p className="mt-1.5 text-[0.72rem] text-ink-muted">{meta}</p>
    </div>
  );
}

function BreakdownRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="tnum font-semibold text-ink">{formatPaise(value)}</dd>
    </div>
  );
}
