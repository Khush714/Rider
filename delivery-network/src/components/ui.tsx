"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";

const P: Record<string, string> = {
  home: "M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10",
  wallet: "M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V7zm0 0V6a2 2 0 012-2h11M17 14h.01",
  help: "M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1-1.5 2M12 17h.01",
  user: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0",
  bell: "M6 9a6 6 0 1112 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 004 0",
  nav: "M3 11l18-8-8 18-2-8-8-2z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6L6 18",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z",
  pin: "M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z",
  clock: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2",
  store: "M4 9l1-5h14l1 5M4 9v11h16V9M4 9a3 3 0 006 0 3 3 0 006 0 3 3 0 004 0M10 20v-6h4v6",
  bag: "M6 8h12l1 12H5L6 8zM9 8V6a3 3 0 016 0v2",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zM9 12l2 2 4-4",
  bolt: "M13 2L4 14h7l-1 8 9-12h-7l1-8z",
  alert: "M12 3l10 18H2L12 3zM12 10v5M12 18h.01",
  chevron: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  camera: "M4 8h3l2-3h6l2 3h3v12H4V8zM12 17a4 4 0 100-8 4 4 0 000 8z",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  bike: "M6 18a3 3 0 100-6 3 3 0 000 6zM18 18a3 3 0 100-6 3 3 0 000 6zM6 15l4-7h5l3 7M10 8l2 7M9 6h3",
  gps: "M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v3M12 19v3M2 12h3M19 12h3",
  wifi: "M2 9a15 15 0 0120 0M5 12.5a10 10 0 0114 0M8.5 16a5 5 0 017 0M12 19.5h.01",
  logout: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  map: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14",
  sun: "M12 3a6 6 0 00-9 9 9 9 0 009 9 9 9 0 009-9 6 6 0 00-9-9zM12 12h.01",
  moon: "M21 12.79A9 9 0 0111.21 3 7 7 0 0021 12.79z",
  rupee: "M7 5h10M7 9h10M7 5c5 0 7 2 7 4s-2 4-7 4l7 6",
  users: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2 20a7 7 0 0114 0M17 11a3 3 0 100-6M22 20a6 6 0 00-4-5.6",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.3l2-1.5-2-3.4-2.3 1a7 7 0 00-2.2-1.3L14 3h-4l-.4 2.5a7 7 0 00-2.2 1.3l-2.3-1-2 3.4 2 1.5a7 7 0 000 2.6l-2 1.5 2 3.4 2.3-1a7 7 0 002.2 1.3L10 21h4l.4-2.5a7 7 0 002.2-1.3l2.3 1 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z",
  file: "M6 3h8l4 4v14H6V3zM14 3v4h4M9 13h6M9 17h6",
  lock: "M6 11h12v9H6v-9zM8 11V8a4 4 0 118 0v3",
  refresh: "M20 11a8 8 0 00-14-4L4 9M4 4v5h5M4 13a8 8 0 0014 4l2-2M20 20v-5h-5",
  plus: "M12 5v14M5 12h14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
};

export function Icon({ name, size = 22, className = "", stroke = 1.9 }: { name: keyof typeof P | string; size?: number; className?: string; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={P[name] ?? P.alert} />
    </svg>
  );
}

export function Spinner({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="animate-spin" aria-label="Loading">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".2" strokeWidth="3" />
      <path d="M21 12a9 9 0 00-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

type Tone = "neutral" | "go" | "warn" | "bad" | "info" | "brand" | "dark";
const TONES: Record<Tone, string> = {
  neutral: "bg-canvas text-ink-2", go: "bg-go-50 text-go", warn: "bg-warn-50 text-warn", bad: "bg-bad-50 text-bad", info: "bg-info-50 text-info", brand: "bg-brand-50 text-brand-600", dark: "bg-ink text-white",
};
export function Badge({ tone = "neutral", children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={`chip ${TONES[tone]}`}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function statusTone(s: string): Tone {
  if (["DELIVERED", "APPROVED", "AVAILABLE", "PAID", "VERIFIED", "RESOLVED", "ACTIVE", "SENT"].includes(s)) return "go";
  if (["CANCELLED", "FAILED", "REJECTED", "SUSPENDED", "DEACTIVATED", "UNASSIGNABLE", "CRITICAL", "HIGH", "DISABLED"].includes(s)) return "bad";
  if (["OFFERED", "SEARCHING", "PENDING_VERIFICATION", "PENDING", "REQUESTED", "OPEN", "MEDIUM", "PAUSED", "TEMPORARILY_UNAVAILABLE", "AWAITING_MERCHANT", "ESCALATED", "DRAFT"].includes(s)) return "warn";
  if (s === "OFFLINE" || s === "LOW") return "neutral";
  return "info";
}

export function Sheet({ open, onClose, title, children, tall }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; tall?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal>
      <div className="absolute inset-0 bg-ink/45" onClick={onClose} />
      <div className={`sv-sheet relative w-full max-w-md rounded-t-3xl bg-surface p-5 pb-8 shadow-[var(--shadow-float)] sm:rounded-3xl ${tall ? "max-h-[88dvh] overflow-y-auto" : "max-h-[85dvh] overflow-y-auto"}`}>
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line sm:hidden" />
        {title && (
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-lg font-bold">{title}</h3>
            <button onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full bg-canvas" aria-label="Close"><Icon name="x" size={18} /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-ink-3">{hint}</span>}
    </label>
  );
}

export function useToast() {
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 4200);
    return () => clearTimeout(t);
  }, [msg]);
  const node = msg ? (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex justify-center px-4" role="status">
      <div className={`sv-sheet pointer-events-auto max-w-md rounded-2xl px-4 py-3 text-[14px] font-medium text-white shadow-[var(--shadow-float)] ${msg.tone === "ok" ? "bg-ink" : "bg-bad"}`}>{msg.text}</div>
    </div>
  ) : null;
  const toast = useCallback((text: string, tone: "ok" | "err" = "ok") => setMsg({ text, tone }), []);
  return { toast, node };
}

export function Empty({ icon = "bag", title, body }: { icon?: string; title: string; body?: string }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <div className="mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-canvas text-ink-3"><Icon name={icon} size={26} /></div>
      <div className="font-semibold">{title}</div>
      {body && <div className="mt-1 max-w-xs text-sm text-ink-3">{body}</div>}
    </div>
  );
}

export function Logo({ size = 30, light }: { size?: number; light?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon.svg" width={size} height={size} alt="" className="rounded-[9px]" />
      <span className={`text-[17px] font-extrabold tracking-tight ${light ? "text-white" : "text-ink"}`}>
        Savour <span className="font-semibold text-brand">Delivery</span>
      </span>
    </div>
  );
}
