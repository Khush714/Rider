"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ApiRequestError, RiderProvider, useRiderState } from "@/components/rider-v2/providers";
import { OfferSheet } from "@/components/rider-v2/offer-sheet";
import { ToastProvider, cx } from "@/components/rider-v2/ui";
import { Icon, type IconName } from "@/components/rider-v2/icons";

const NAV_ITEMS: { href: string; label: string; icon: IconName }[] = [
  { href: "/rider/home", label: "Home", icon: "home" },
  { href: "/rider/deliveries", label: "Deliveries", icon: "deliveries" },
  { href: "/rider/earnings", label: "Earnings", icon: "wallet" },
  { href: "/rider/cash", label: "Cash", icon: "cash" },
  { href: "/rider/profile", label: "Profile", icon: "user" },
];

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <RiderProvider>
        <ShellFrame>{children}</ShellFrame>
      </RiderProvider>
    </ToastProvider>
  );
}

function ShellFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const { error } = useRiderState();
  const hideNav = pathname.startsWith("/delivery/");
  const unauthorized = error instanceof ApiRequestError && error.status === 401;

  if (unauthorized) {
    return (
      <div className="grid min-h-dvh place-items-center px-8 text-center">
        <div>
          <span className="mx-auto block h-8 w-8 animate-spin rounded-full border-2 border-brand border-t-transparent" />
          <p className="mt-4 text-[0.9rem] font-semibold text-ink">Taking you to sign in…</p>
          <p className="mt-1 text-[0.8rem] text-ink-soft">Your session has ended.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative mx-auto flex min-h-dvh w-full max-w-[480px] flex-col bg-canvas shadow-app md:border-x md:border-line/70">
      <NetworkBanner />
      <main className={cx("flex-1", hideNav ? "" : "pb-28")}>{children}</main>
      {hideNav ? null : <BottomNav />}
      <OfferSheet />
    </div>
  );
}

function NetworkBanner() {
  const { networkOnline, isRefreshing } = useRiderState();
  if (networkOnline) return null;
  return (
    <div
      className="flex items-center gap-2 bg-warn-soft px-4 py-2.5 text-[0.78rem] font-semibold text-warn"
      role="status"
    >
      <Icon name="wifiOff" className="h-4 w-4 shrink-0" />
      <span className="flex-1">
        You&apos;re offline. {isRefreshing ? "Reconnecting…" : "Showing the last synced information."}
      </span>
    </div>
  );
}

function BottomNav() {
  const pathname = usePathname() ?? "";
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 mx-auto w-full max-w-[480px] border-t border-line/70 bg-surface/95 pb-[max(0.4rem,env(safe-area-inset-bottom))] backdrop-blur-xl md:border-x md:border-line/70"
      aria-label="Primary navigation"
    >
      <ul className="flex items-stretch justify-between px-3 pt-1.5">
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "group flex min-h-[3.6rem] flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 transition-colors",
                  active ? "text-brand" : "text-ink-muted hover:text-ink-soft",
                )}
              >
                <span
                  className={cx(
                    "grid h-9 w-14 place-items-center rounded-full transition-colors duration-200",
                    active ? "bg-brand-soft" : "bg-transparent",
                  )}
                >
                  <Icon name={item.icon} className="h-[1.35rem] w-[1.35rem]" strokeWidth={active ? 2 : 1.7} />
                </span>
                <span className={cx("text-[0.68rem] leading-none", active ? "font-bold" : "font-medium")}>
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
