"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { clearSessionToken, readSessionToken } from "@/lib/redesign/client-session";
import type { RiderStateDTO } from "@/lib/redesign/types";

export class ApiRequestError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  // Send the stored session token when we have one. It works even when the
  // browser drops cookies (embedded frames), and the server validates it.
  const token = readSessionToken();
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...init,
      headers: {
        ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...authHeaders,
        ...((init?.headers as Record<string, string> | undefined) ?? {}),
      },
    });
  } catch {
    throw new ApiRequestError(
      "You appear to be offline. Check your connection and try again.",
      0,
      "NETWORK",
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & { error?: { code?: string; message?: string } })
    | null;

  if (!response.ok) {
    throw new ApiRequestError(
      payload?.error?.message ?? "Something went wrong. Please try again.",
      response.status,
      payload?.error?.code ?? "UNKNOWN",
    );
  }
  return payload as T;
}

async function stateFetcher(url: string): Promise<RiderStateDTO> {
  return apiRequest<RiderStateDTO>(url);
}

export type LiveLocation = {
  status: "idle" | "requesting" | "granted" | "denied" | "unavailable";
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  updatedAt: string | null;
  error: string | null;
};

export type RiderPoint = { lat: number; lng: number; source: "gps" | "last_known" | "pickup" };

type RiderContextValue = {
  state: RiderStateDTO | null;
  error: ApiRequestError | null;
  isLoading: boolean;
  isRefreshing: boolean;
  refresh: () => Promise<RiderStateDTO | undefined>;
  geo: LiveLocation;
  riderPoint: RiderPoint | null;
  networkOnline: boolean;
};

const RiderContext = createContext<RiderContextValue | null>(null);

export function RiderProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [networkOnline, setNetworkOnline] = useState(true);
  const [geo, setGeo] = useState<LiveLocation>({
    status: "requesting",
    lat: null,
    lng: null,
    accuracy: null,
    updatedAt: null,
    error: null,
  });
  const lastPosted = useRef<{ at: number; lat: number; lng: number } | null>(null);
  const onlineRef = useRef(true);

  const { data, error, isLoading, isValidating, mutate } = useSWR<RiderStateDTO>(
    "/api/rider-compat/rider/state",
    stateFetcher,
    {
      refreshInterval: 5000,
      refreshWhenHidden: false,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      dedupingInterval: 1200,
      shouldRetryOnError: false,
      keepPreviousData: true,
    },
  );

  const refresh = useCallback(async () => {
    try {
      return await mutate();
    } catch {
      return undefined;
    }
  }, [mutate]);

  const isUnauthorized = error instanceof ApiRequestError && error.status === 401;
  useEffect(() => {
    if (!isUnauthorized) return;
    clearSessionToken();
    router.replace("/rider/signin");
  }, [isUnauthorized, router]);

  // Network connectivity — surfaced in the shell so failures are explainable.
  useEffect(() => {
    const update = () => {
      onlineRef.current = navigator.onLine;
      setNetworkOnline(navigator.onLine);
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // Live GPS. Permission is requested once on mount; failures degrade gracefully.
  useEffect(() => {
    let cancelled = false;

    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      // Defer the state update out of the effect body.
      void Promise.resolve().then(() => {
        if (cancelled) return;
        setGeo((prev) => ({
          ...prev,
          status: "unavailable",
          error: "Location isn't supported on this device.",
        }));
      });
      return () => {
        cancelled = true;
      };
    }

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (cancelled) return;
        const { latitude, longitude, accuracy } = position.coords;
        setGeo({
          status: "granted",
          lat: latitude,
          lng: longitude,
          accuracy: accuracy ?? null,
          updatedAt: new Date().toISOString(),
          error: null,
        });

        const now = Date.now();
        const previous = lastPosted.current;
        const moved =
          !previous ||
          Math.abs(previous.lat - latitude) > 0.0006 ||
          Math.abs(previous.lng - longitude) > 0.0006;
        const stale = !previous || now - previous.at > 20_000;

        if (moved || (stale && now - (previous?.at ?? 0) > 8_000)) {
          if (!onlineRef.current) return;
          lastPosted.current = { at: now, lat: latitude, lng: longitude };
          void apiRequest("/api/rider-compat/rider/location", {
            method: "POST",
            body: JSON.stringify({ lat: latitude, lng: longitude, accuracy }),
          }).catch(() => undefined);
        }
      },
      (geoError) => {
        if (cancelled) return;
        const denied = geoError.code === 1;
        setGeo((prev) => ({
          ...prev,
          status: denied ? "denied" : "unavailable",
          error: denied
            ? "Location permission is off. Turn it on in your browser settings to share live location."
            : "GPS signal is unavailable right now. Using your last known position.",
        }));
      },
      { enableHighAccuracy: true, maximumAge: 12_000, timeout: 20_000 },
    );

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
    };
  }, []);

  const riderPoint = useMemo<RiderPoint | null>(() => {
    if (geo.status === "granted" && geo.lat != null && geo.lng != null) {
      return { lat: geo.lat, lng: geo.lng, source: "gps" };
    }
    const last = data?.rider.lastLocation;
    if (last) return { lat: last.lat, lng: last.lng, source: "last_known" };
    const pickup = data?.activeOrder?.restaurant;
    if (pickup) return { lat: pickup.lat, lng: pickup.lng, source: "pickup" };
    return null;
  }, [geo.lat, geo.lng, geo.status, data?.rider.lastLocation, data?.activeOrder?.restaurant]);

  const value = useMemo<RiderContextValue>(
    () => ({
      state: data ?? null,
      error: (error as ApiRequestError | undefined) ?? null,
      isLoading,
      isRefreshing: isValidating,
      refresh,
      geo,
      riderPoint,
      networkOnline,
    }),
    [data, error, isLoading, isValidating, refresh, geo, riderPoint, networkOnline],
  );

  return <RiderContext.Provider value={value}>{children}</RiderContext.Provider>;
}

export function useRiderState(): RiderContextValue {
  const context = useContext(RiderContext);
  if (!context) {
    throw new Error("useRiderState must be used inside RiderProvider");
  }
  return context;
}
