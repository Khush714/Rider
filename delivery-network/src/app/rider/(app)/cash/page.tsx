"use client";

import useSWR from "swr";
import { apiRequest, ApiRequestError } from "@/components/rider-v2/providers";
import { ErrorState, PageHeader, Skeleton } from "@/components/rider-v2/ui";
import { formatPaise } from "@/lib/redesign/format";

type CashStatus = {
  collectedPaise: number;
  handedOverPaise: number;
  duePaise: number;
  codDeliveries: number;
};

async function fetcher(url: string): Promise<CashStatus> {
  return apiRequest<CashStatus>(url);
}

export default function CashPage() {
  const { data, error, isLoading, mutate } = useSWR<CashStatus>(
    "/api/rider-compat/rider/cash/status",
    fetcher,
    { refreshInterval: 15000, revalidateOnFocus: true, shouldRetryOnError: false },
  );

  return (
    <>
      <PageHeader title="Cash" subtitle="Track COD cash collected on your deliveries" />
      {isLoading && !data ? (
        <div className="space-y-3 px-5 pt-5">
          <Skeleton className="h-36 rounded-[1.75rem]" />
          <Skeleton className="h-24 rounded-[1.4rem]" />
          <Skeleton className="h-24 rounded-[1.4rem]" />
        </div>
      ) : error && !data ? (
        <ErrorState
          title="We couldn't load your cash summary"
          description={(error as ApiRequestError).message}
          onRetry={() => void mutate()}
        />
      ) : data ? (
        <div className="space-y-4 px-5 pt-5">
          <section className="rounded-[1.75rem] bg-[#fff3df] p-5 text-[#713d0c]">
            <p className="text-xs font-bold uppercase tracking-[0.14em]">Cash still to hand over</p>
            <p className="tnum mt-2 text-4xl font-extrabold">{formatPaise(data.duePaise)}</p>
            <p className="mt-2 text-sm leading-relaxed text-[#895a2c]">
              This is COD cash outstanding with you. It is separate from your delivery earnings and payouts.
            </p>
          </section>

          <section className="grid grid-cols-2 gap-3">
            <div className="rounded-[1.4rem] border border-line bg-surface p-4">
              <p className="text-xs font-semibold text-ink-muted">Total collected</p>
              <p className="tnum mt-2 text-xl font-extrabold text-ink">{formatPaise(data.collectedPaise)}</p>
            </div>
            <div className="rounded-[1.4rem] border border-line bg-surface p-4">
              <p className="text-xs font-semibold text-ink-muted">Handed over</p>
              <p className="tnum mt-2 text-xl font-extrabold text-ink">{formatPaise(data.handedOverPaise)}</p>
            </div>
          </section>

          <div className="rounded-2xl bg-canvas-deep/70 px-4 py-3">
            <p className="text-sm font-semibold text-ink">{data.codDeliveries} COD deliveries counted</p>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              Your outstanding amount updates when operations records a cash handover. Do not treat COD cash as earnings.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
