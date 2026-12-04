"use client";

export class ApiFail extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown, public retryAfterSec?: number) {
    super(message);
  }
}

const TOKEN_KEY = "savour_rider_token";
export const riderToken = {
  get: () => (typeof window === "undefined" ? null : localStorage.getItem(TOKEN_KEY)),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

type Opts = { method?: string; body?: unknown; form?: FormData; headers?: Record<string, string>; retries?: number; signal?: AbortSignal };

async function request<T>(base: string, path: string, headers: Record<string, string>, o: Opts, onUnauthorized?: () => void): Promise<T> {
  const method = o.method ?? "GET";
  const retries = method === "GET" ? (o.retries ?? 2) : 0;
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(`${base}/${path}`, {
        method,
        headers: { ...headers, ...o.headers, ...(o.body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: o.form ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
        credentials: "same-origin",
        signal: o.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401) onUnauthorized?.();
        const e = json?.error ?? {};
        const detailRetry = e.details && typeof e.details === "object" && "retryAfterSec" in e.details
          ? e.details.retryAfterSec
          : undefined;
        const headerRetry = Number(res.headers.get("Retry-After"));
        const retryAfterSec = typeof detailRetry === "number" && Number.isFinite(detailRetry)
          ? detailRetry
          : Number.isFinite(headerRetry) && headerRetry > 0
            ? headerRetry
            : undefined;
        throw new ApiFail(res.status, e.code ?? "ERROR", e.message ?? "Something went wrong", e.details, retryAfterSec);
      }
      return json.data as T;
    } catch (e) {
      if (e instanceof ApiFail) {
        if (e.status >= 500 && attempt < retries) { attempt++; await new Promise((r) => setTimeout(r, 600 * attempt)); continue; }
        throw e;
      }
      if (attempt < retries) { attempt++; await new Promise((r) => setTimeout(r, 600 * attempt)); continue; }
      throw new ApiFail(0, "NETWORK", "No connection. Check your internet and try again.");
    }
  }
}

export const riderApi = <T,>(path: string, o: Opts = {}) =>
  request<T>("/api/rider", path, riderToken.get() ? { Authorization: `Bearer ${riderToken.get()}` } : {}, o, () => {
    riderToken.clear();
    window.dispatchEvent(new Event("savour:signed-out"));
  });

export const adminApi = <T,>(path: string, o: Opts = {}) =>
  request<T>("/api/admin", path, {}, o, () => window.dispatchEvent(new Event("savour:admin-signed-out")));

export const inr = (paise: number) =>
  `${paise < 0 ? "-" : ""}₹${(Math.abs(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const km = (m: number | null | undefined) => (m == null ? "—" : m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
export const ago = (d: string | Date | null | undefined) => {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return `${Math.max(0, s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};
export const clock = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "—");
export const human = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
