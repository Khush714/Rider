"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ApiRequestError, apiRequest, useRiderState } from "@/components/rider-v2/providers";
import {
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedControl,
  Skeleton,
  cx,
  useToast,
} from "@/components/rider-v2/ui";
import { Icon, type IconName } from "@/components/rider-v2/icons";
import { relativeTime } from "@/lib/redesign/format";
import type { NotificationDTO } from "@/lib/redesign/types";

type CategoryFilter = "all" | "offer" | "delivery" | "earnings" | "account";

const CATEGORY_META: Record<string, { icon: IconName; tone: string; label: string }> = {
  offer: { icon: "package", tone: "bg-brand-tint text-brand", label: "Requests" },
  delivery: { icon: "navigation", tone: "bg-info-soft text-info", label: "Deliveries" },
  earnings: { icon: "wallet", tone: "bg-accent-soft text-warn", label: "Earnings" },
  account: { icon: "shield", tone: "bg-canvas-deep text-ink-soft", label: "Account" },
};

async function fetcher(url: string): Promise<{ items: NotificationDTO[]; unread: number }> {
  return apiRequest<{ items: NotificationDTO[]; unread: number }>(url);
}

export default function NotificationsPage() {
  const [filter, setFilter] = useState<CategoryFilter>("all");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const router = useRouter();
  const toast = useToast();
  const { refresh } = useRiderState();

  const { data, error, isLoading, mutate } = useSWR<{ items: NotificationDTO[]; unread: number }>(
    `/api/rider-compat/notifications?category=${filter}`,
    fetcher,
    { refreshInterval: 15_000, revalidateOnFocus: true, keepPreviousData: true, shouldRetryOnError: false },
  );

  const openNotification = async (notification: NotificationDTO) => {
    if (busyId) return;
    if (!notification.readAt) {
      setBusyId(notification.id);
      try {
        const result = await apiRequest<{ items: NotificationDTO[]; unread: number }>("/api/rider-compat/notifications", {
          method: "POST",
          body: JSON.stringify({ id: notification.id }),
        });
        await mutate(result, { revalidate: false });
        void refresh();
      } catch {
        // Reading a notification must never block navigation.
      } finally {
        setBusyId(null);
      }
    }
    if (notification.link) router.push(notification.link);
  };

  const markAllRead = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    try {
      const result = await apiRequest<{ items: NotificationDTO[]; unread: number }>("/api/rider-compat/notifications", {
        method: "POST",
        body: JSON.stringify({ all: true }),
      });
      await mutate(result, { revalidate: false });
      toast({ tone: "success", title: "All caught up", message: "Every notification is marked as read." });
      void refresh();
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't update notifications", message: err.message });
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle={data?.unread ? `${data.unread} unread` : "You're all caught up"}
        backHref="/home"
        right={
          data && data.unread > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => void markAllRead()} loading={markingAll}>
              Mark all read
            </Button>
          ) : null
        }
      />

      <div className="px-5 pt-4">
        <div className="no-scrollbar -mx-1 overflow-x-auto px-1 pb-1">
          <SegmentedControl<CategoryFilter>
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "offer", label: "Requests" },
              { value: "delivery", label: "Deliveries" },
              { value: "earnings", label: "Earnings" },
              { value: "account", label: "Account" },
            ]}
          />
        </div>

        <div className="mt-4 pb-6">
          {isLoading && !data ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} className="h-[5.2rem] rounded-[1.4rem]" />
              ))}
            </div>
          ) : error && !data ? (
            <ErrorState
              title="We couldn't load your notifications"
              description={(error as ApiRequestError).message}
              onRetry={() => void mutate()}
            />
          ) : data && data.items.length === 0 ? (
            <div className="sv-card">
              <EmptyState
                icon="bell"
                title="Nothing here yet"
                description="Delivery requests, completed jobs, payouts and account updates will appear here."
              />
            </div>
          ) : (
            <ul className="space-y-2.5">
              {data?.items.map((notification) => {
                const meta = CATEGORY_META[notification.category] ?? CATEGORY_META.account;
                const unread = !notification.readAt;
                return (
                  <li key={notification.id}>
                    <button
                      type="button"
                      onClick={() => void openNotification(notification)}
                      className={cx(
                        "flex w-full items-start gap-3.5 rounded-[1.4rem] border p-4 text-left shadow-card transition active:scale-[0.99]",
                        unread ? "border-brand/25 bg-surface" : "border-line/80 bg-surface-muted",
                      )}
                    >
                      <span className={cx("grid h-10 w-10 shrink-0 place-items-center rounded-2xl", meta.tone)}>
                        <Icon name={meta.icon} className="h-[1.1rem] w-[1.1rem]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span
                            className={cx(
                              "text-[0.9rem] leading-snug",
                              unread ? "font-bold text-ink" : "font-semibold text-ink-soft",
                            )}
                          >
                            {notification.title}
                          </span>
                          {unread ? <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" /> : null}
                        </span>
                        <span className="mt-1 block text-[0.82rem] leading-relaxed text-ink-soft">
                          {notification.body}
                        </span>
                        <span className="mt-2 flex items-center gap-2 text-[0.7rem] font-semibold text-ink-muted">
                          <span>{relativeTime(notification.createdAt)}</span>
                          <span className="h-1 w-1 rounded-full bg-line-strong" />
                          <span>{meta.label}</span>
                          {notification.link ? (
                            <>
                              <span className="h-1 w-1 rounded-full bg-line-strong" />
                              <span className="flex items-center gap-0.5 text-brand">
                                Open
                                <Icon name="chevronRight" className="h-3 w-3" />
                              </span>
                            </>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
