"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { ApiRequestError, apiRequest } from "@/components/rider-v2/providers";
import {
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedControl,
  Skeleton,
  StatusPill,
  cx,
} from "@/components/rider-v2/ui";
import { Icon } from "@/components/rider-v2/icons";
import { formatDayTime, formatPaise } from "@/lib/redesign/format";
import { statusLabel, type OrderDTO } from "@/lib/redesign/order-config";
import type { DeliveryListDTO } from "@/lib/redesign/types";

type StatusFilter = "all" | "delivered" | "cancelled";
type RangeFilter = "today" | "7d" | "30d" | "all";

const PAGE_SIZE = 15;

async function fetcher(url: string): Promise<DeliveryListDTO> {
  return apiRequest<DeliveryListDTO>(url);
}

export default function DeliveriesPage() {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [range, setRange] = useState<RangeFilter>("30d");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [extra, setExtra] = useState<{ key: string; items: OrderDTO[] }>({ key: "", items: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  // Debounced search keeps typing responsive on low-end devices.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(queryInput.trim().slice(0, 60)), 350);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const queryString = useMemo(
    () =>
      new URLSearchParams({
        status,
        range,
        q: query,
        limit: String(PAGE_SIZE),
        offset: "0",
      }).toString(),
    [query, range, status],
  );
  const key = `/api/rider-compat/orders?${queryString}`;

  const { data, error, isLoading, mutate } = useSWR<DeliveryListDTO>(key, fetcher, {
    keepPreviousData: false,
    shouldRetryOnError: false,
  });

  const extraItems = extra.key === key ? extra.items : [];
  const items = data ? [...data.items, ...extraItems] : [];
  const total = data?.total ?? 0;
  const hasFilters = status !== "all" || range !== "30d" || query.length > 0;

  const loadMore = async () => {
    if (loadingMore || !data) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const nextParams = new URLSearchParams({
        status,
        range,
        q: query,
        limit: String(PAGE_SIZE),
        offset: String(items.length),
      });
      const next = await apiRequest<DeliveryListDTO>(`/api/rider-compat/orders?${nextParams.toString()}`);
      setExtra({ key, items: [...extraItems, ...next.items] });
    } catch (requestError) {
      setMoreError((requestError as ApiRequestError).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const clearFilters = () => {
    setStatus("all");
    setRange("all");
    setQueryInput("");
    setQuery("");
    setExtra({ key: "", items: [] });
  };

  return (
    <>
      <PageHeader title="Deliveries" subtitle="Every job you've completed or cancelled" />

      <div className="space-y-4 px-5 pt-4">
        <div className="relative">
          <Icon
            name="search"
            className="pointer-events-none absolute left-4 top-1/2 h-[1.05rem] w-[1.05rem] -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            inputMode="search"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="Search order, restaurant or area"
            aria-label="Search deliveries"
            className="min-h-[3.25rem] w-full rounded-2xl border border-line-strong bg-surface pl-11 pr-4 text-[0.95rem] font-medium text-ink outline-none transition-colors placeholder:font-normal placeholder:text-ink-muted focus:border-brand"
          />
        </div>

        <div className="no-scrollbar -mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1">
          <SegmentedControl<StatusFilter>
            size="sm"
            value={status}
            onChange={setStatus}
            options={[
              { value: "all", label: "All" },
              { value: "delivered", label: "Delivered" },
              { value: "cancelled", label: "Cancelled" },
            ]}
          />
          <SegmentedControl<RangeFilter>
            size="sm"
            value={range}
            onChange={setRange}
            options={[
              { value: "today", label: "Today" },
              { value: "7d", label: "7 days" },
              { value: "30d", label: "30 days" },
              { value: "all", label: "All time" },
            ]}
          />
        </div>

        {isLoading ? (
          <div className="space-y-3 pt-1">
            {[0, 1, 2, 3, 4].map((index) => (
              <Skeleton key={index} className="h-[5.4rem] rounded-[1.4rem]" />
            ))}
          </div>
        ) : error && !data ? (
          <ErrorState
            title="We couldn't load your deliveries"
            description={(error as ApiRequestError).message}
            onRetry={() => void mutate()}
          />
        ) : items.length === 0 ? (
          <div className="sv-card">
            <EmptyState
              icon={hasFilters ? "filter" : "deliveries"}
              title={hasFilters ? "No deliveries match these filters" : "No deliveries yet"}
              description={
                hasFilters
                  ? "Try a different date range, or clear the search to see everything."
                  : "Once you complete your first delivery it will appear here with its earnings."
              }
              action={
                hasFilters ? (
                  <Button variant="secondary" size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : null
              }
            />
          </div>
        ) : (
          <>
            <p className="px-1 text-[0.76rem] font-semibold text-ink-muted">
              Showing {items.length} of {total} {total === 1 ? "delivery" : "deliveries"}
            </p>

            {error ? (
              <p className="flex items-start gap-2 rounded-2xl bg-warn-soft px-3.5 py-2.5 text-[0.78rem] leading-snug text-warn">
                <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                Showing saved results. {(error as ApiRequestError).message}
              </p>
            ) : null}

            <ul className="space-y-3">
              {items.map((order) => {
                const delivered = order.status === "delivered";
                return (
                  <li key={order.id}>
                    <Link
                      href={`/rider/deliveries/${order.id}`}
                      className="flex items-center gap-3.5 rounded-[1.4rem] border border-line/80 bg-surface p-4 shadow-card transition active:scale-[0.99]"
                    >
                      <span
                        className={cx(
                          "grid h-11 w-11 shrink-0 place-items-center rounded-2xl",
                          delivered
                            ? "bg-brand-tint text-brand"
                            : order.status === "cancelled"
                              ? "bg-danger-soft text-danger"
                              : "bg-canvas-deep text-ink-soft",
                        )}
                      >
                        <Icon
                          name={delivered ? "check" : order.status === "cancelled" ? "x" : "clock"}
                          className="h-5 w-5"
                          strokeWidth={2}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[0.92rem] font-bold leading-tight text-ink">
                          {order.restaurant.name}
                        </span>
                        <span className="mt-0.5 block truncate text-[0.8rem] text-ink-soft">
                          → {order.customer.area} · #{order.code}
                        </span>
                        <span className="mt-1 block text-[0.72rem] text-ink-muted">
                          {formatDayTime(order.deliveredAt ?? order.cancelledAt ?? order.createdAt)}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="tnum block text-[0.95rem] font-extrabold leading-none text-ink">
                          {delivered ? formatPaise(order.earnings.totalPaise) : "—"}
                        </span>
                        <StatusPill
                          tone={delivered ? "success" : order.status === "cancelled" ? "danger" : "neutral"}
                          className="mt-1.5"
                        >
                          {statusLabel(order.status)}
                        </StatusPill>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>

            {moreError ? (
              <p className="rounded-2xl bg-danger-soft px-3.5 py-2.5 text-[0.8rem] font-medium text-danger">
                {moreError}
              </p>
            ) : null}

            {items.length < total ? (
              <Button variant="secondary" fullWidth loading={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? "Loading…" : `Load more (${total - items.length} left)`}
              </Button>
            ) : (
              <p className="pb-2 text-center text-[0.76rem] text-ink-muted">You&apos;ve reached the end.</p>
            )}
          </>
        )}
      </div>
    </>
  );
}
