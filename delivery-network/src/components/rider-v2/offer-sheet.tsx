"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiRequestError, apiRequest, useRiderState } from "@/components/rider-v2/providers";
import { Button, StatusPill, cx, useToast } from "@/components/rider-v2/ui";
import { Icon } from "@/components/rider-v2/icons";
import { formatKm, formatMinutes, formatPaise } from "@/lib/redesign/format";
import type { OrderDTO } from "@/lib/redesign/order-config";

const RING_RADIUS = 17;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Full-screen incoming request takeover. The countdown is derived from the
 * server's `offerExpiresAt` (corrected for clock skew) — the server remains the
 * authority on whether an offer can still be accepted.
 */
export function OfferSheet() {
  const { state, refresh } = useRiderState();
  const router = useRouter();
  const toast = useToast();
  const offer = state?.offer ?? null;

  const [countdown, setCountdown] = useState<{ remainingMs: number; totalMs: number } | null>(null);
  const [pending, setPending] = useState<"accept" | "decline" | null>(null);
  const [errorFor, setErrorFor] = useState<{ id: number; message: string } | null>(null);
  const alertedFor = useRef<number | null>(null);

  const offerId = offer?.id ?? null;
  const expiresAtIso = offer?.offerExpiresAt ?? null;
  const offeredAtIso = offer?.offeredAt ?? null;
  const errorMessage = errorFor && errorFor.id === offerId ? errorFor.message : null;

  useEffect(() => {
    if (offerId == null) {
      alertedFor.current = null;
      return;
    }
    if (alertedFor.current === offerId) return;
    alertedFor.current = offerId;
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate([0, 240, 110, 240]);
    }
  }, [offerId]);

  // Countdown runs off the server's authoritative expiry timestamp, so device
  // clock skew can never make the rider accept an offer the server has closed.
  useEffect(() => {
    if (!expiresAtIso || !offeredAtIso) return;
    const expiresAt = new Date(expiresAtIso).getTime();
    const totalMs = Math.max(1, expiresAt - new Date(offeredAtIso).getTime());
    const update = () => {
      setCountdown({ remainingMs: Math.max(0, expiresAt - Date.now()), totalMs });
    };
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [expiresAtIso, offeredAtIso]);

  const windowMs = countdown?.totalMs ?? Math.max(1, (offer ? new Date(offer.offerExpiresAt).getTime() - new Date(offer.offeredAt).getTime() : 1));
  const remainingMs = countdown ? countdown.remainingMs : windowMs;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const fraction = Math.max(0, Math.min(1, remainingMs / windowMs));
  const expired = Boolean(offer) && countdown !== null && remainingMs <= 0 && pending === null;

  useEffect(() => {
    if (expired) void refresh();
  }, [expired, refresh]);

  if (!offer) return null;

  const accept = async () => {
    if (pending) return;
    setPending("accept");
    setErrorFor(null);
    try {
      const result = await apiRequest<{ order: OrderDTO }>(`/api/rider-compat/offers/${offer.id}/accept`, {
        method: "POST",
      });
      await refresh();
      router.push(`/rider/delivery/${result.order.id}`);
      toast({
        tone: "success",
        title: "Delivery accepted",
        message: `Head to ${result.order.restaurant.name}, ${result.order.restaurant.area}.`,
      });
    } catch (error) {
      const err = error as ApiRequestError;
      setErrorFor({ id: offer.id, message: err.message });
      toast({ tone: "error", title: "Couldn't accept the request", message: err.message });
      await refresh();
    } finally {
      setPending(null);
    }
  };

  const decline = async () => {
    if (pending) return;
    setPending("decline");
    setErrorFor(null);
    try {
      await apiRequest(`/api/rider-compat/offers/${offer.id}/decline`, { method: "POST" });
      await refresh();
      toast({ tone: "info", title: "Request declined", message: "We'll send the next one when it's available." });
    } catch (error) {
      const err = error as ApiRequestError;
      setErrorFor({ id: offer.id, message: err.message });
      await refresh();
    } finally {
      setPending(null);
    }
  };

  const earnings = offer.earnings;

  return (
    <div
      className="fixed inset-0 z-[80] flex justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="New delivery request"
    >
      <div className="absolute inset-0 bg-ink/60 backdrop-blur-[3px]" />
      <div className="relative mt-auto max-h-[95dvh] w-full max-w-[480px] animate-sheet-up overflow-y-auto rounded-t-[1.9rem] bg-surface px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-4 shadow-float">
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-line-strong" />

        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand opacity-60" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand" />
              </span>
              <p className="text-[0.68rem] font-bold uppercase tracking-[0.16em] text-ink-muted">
                New delivery request
              </p>
            </div>
            <p className="mt-2 text-[1.7rem] font-extrabold leading-none tracking-tight text-ink">
              {formatPaise(earnings.totalPaise)}
            </p>
            <p className="mt-1.5 text-[0.8rem] text-ink-soft">
              {formatPaise(earnings.basePaise)} base
              {earnings.distancePaise > 0 ? ` + ${formatPaise(earnings.distancePaise)} distance` : ""}
              {earnings.tipPaise > 0 ? ` + ${formatPaise(earnings.tipPaise)} tip` : ""}
            </p>
          </div>

          <div className="relative grid h-[4.4rem] w-[4.4rem] shrink-0 place-items-center">
            <svg viewBox="0 0 44 44" className="absolute inset-0 h-full w-full -rotate-90">
              <circle cx="22" cy="22" r={RING_RADIUS} fill="none" stroke="currentColor" strokeWidth="3.4" className="text-canvas-deep" />
              <circle
                cx="22"
                cy="22"
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="3.4"
                strokeLinecap="round"
                className={cx("transition-[stroke-dashoffset] duration-200 ease-linear", remainingSec <= 10 ? "text-danger" : "text-brand")}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
              />
            </svg>
            <div className="tnum text-center leading-none">
              <span className={cx("text-[1.15rem] font-extrabold", remainingSec <= 10 ? "text-danger" : "text-ink")}>
                {remainingSec}
              </span>
              <span className="block text-[0.55rem] font-bold uppercase tracking-[0.12em] text-ink-muted">sec</span>
            </div>
          </div>
        </div>

        <div className="mt-5 rounded-[1.4rem] border border-line/80 bg-surface-muted p-4">
          <div className="flex gap-3.5">
            <div className="flex w-4 flex-col items-center pt-2">
              <span className="h-2.5 w-2.5 rounded-full bg-brand" />
              <span className="my-1 w-px flex-1 border-l border-dashed border-line-strong" />
              <span className="h-2.5 w-2.5 rounded-full bg-ink" />
            </div>
            <div className="min-w-0 flex-1 space-y-4">
              <div>
                <p className="text-[0.66rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Pickup</p>
                <p className="mt-1 truncate text-[0.98rem] font-bold text-ink">{offer.restaurant.name}</p>
                <p className="mt-0.5 truncate text-[0.8rem] text-ink-soft">
                  {offer.restaurant.cuisine} · {offer.restaurant.area}
                </p>
                <p className="tnum mt-1.5 text-[0.76rem] font-semibold text-brand">
                  {formatKm(offer.pickupDistanceKm)} from you · ready in ~{offer.restaurant.prepMinutes} min
                </p>
              </div>
              <div>
                <p className="text-[0.66rem] font-bold uppercase tracking-[0.14em] text-ink-muted">Drop</p>
                <p className="mt-1 truncate text-[0.98rem] font-bold text-ink">{offer.customer.area}</p>
                <p className="mt-0.5 line-clamp-2 text-[0.8rem] leading-snug text-ink-soft">
                  {offer.customer.address}
                </p>
                <p className="tnum mt-1.5 text-[0.76rem] font-semibold text-ink-soft">
                  {formatKm(offer.deliveryDistanceKm)} delivery ride
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <StatusPill tone="brand" dot>
            ~{formatMinutes(offer.etaMinutes)} total
          </StatusPill>
          <StatusPill tone="neutral">#{offer.code}</StatusPill>
          {offer.payment.method === "cod" ? (
            <StatusPill tone="warn">Collect {formatPaise(offer.payment.codPaise)}</StatusPill>
          ) : (
            <StatusPill tone="info">Prepaid</StatusPill>
          )}
        </div>

        {errorMessage ? (
          <p className="mt-3 flex items-start gap-2 rounded-2xl bg-danger-soft px-3.5 py-2.5 text-[0.82rem] font-medium text-danger">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
            {errorMessage}
          </p>
        ) : null}

        <div className="mt-5 space-y-2.5">
          {expired ? (
            <>
              <p className="rounded-2xl bg-canvas-deep px-4 py-3.5 text-center text-[0.86rem] font-semibold text-ink-soft">
                This request has expired. Stay online — the next one is on its way.
              </p>
              <Button variant="secondary" fullWidth onClick={() => void refresh()}>
                <Icon name="refresh" className="h-4 w-4" />
                Refresh
              </Button>
            </>
          ) : (
            <>
              <Button size="lg" fullWidth onClick={accept} loading={pending === "accept"} disabled={pending !== null || remainingMs <= 0}>
                {pending === "accept" ? "Accepting…" : "Accept delivery"}
              </Button>
              <Button variant="secondary" fullWidth onClick={decline} loading={pending === "decline"} disabled={pending !== null}>
                {pending === "decline" ? "Declining…" : "Decline"}
              </Button>
            </>
          )}
        </div>

        <p className="mt-4 flex items-start gap-2 text-[0.72rem] leading-snug text-ink-muted">
          <Icon name="shield" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Only accept if you can reach the kitchen in time. Never use your phone while riding — pull over safely first.
        </p>
      </div>
    </div>
  );
}
