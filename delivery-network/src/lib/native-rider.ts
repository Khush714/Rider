"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Native-only helpers. Every import is dynamic so the web PWA never pulls Capacitor
 * plugins into its bundle. All plugin calls are no-ops on the web.
 */

export type NativeFix = { lat: number; lng: number; accuracy: number; recordedAt: string };

let nativePromise: Promise<boolean> | null = null;
export async function isNative(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!nativePromise) {
    nativePromise = import("@capacitor/core")
      .then(({ Capacitor }) => Capacitor.isNativePlatform())
      .catch(() => false);
  }
  return nativePromise;
}

let bgStart: Promise<any> | null = null;
async function background() {
  if (!bgStart) bgStart = import("@capgo/background-geolocation").then((m) => m.BackgroundGeolocation);
  return bgStart;
}

export async function startNativeTracking(o: { active: boolean; activeSec: number; idleSec: number; tokenGetter: () => string | null }): Promise<void> {
  if (!(await isNative())) return;
  const bg = await background();
  const token = o.tokenGetter();
  if (!token) return;
  const intervalMs = (o.active ? o.activeSec : o.idleSec) * 1000;
  await bg.start(
    {
      backgroundMessage: "Savour is sharing your location while you are online.",
      backgroundTitle: "Savour Rider tracking",
      requestPermissions: true,
      stale: false,
      distanceFilter: 0,
      minIntervalMs: intervalMs,
      networkFallback: true,
      // Native POSTs are best-effort; do not keep an on-device location history.
      locationLog: false,
      url: `${window.location.origin}/api/rider/location`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    },
    (loc?: any, error?: any) => {
      if (error) return;
      if (loc && typeof loc.latitude === "number" && typeof loc.longitude === "number") {
        window.dispatchEvent(new CustomEvent("savour:native-fix", { detail: { lat: loc.latitude, lng: loc.longitude, accuracy: loc.accuracy ?? 0, recordedAt: new Date(loc.time ?? Date.now()).toISOString() } }));
      }
    },
  );
}

export async function stopNativeTracking(): Promise<void> {
  if (!(await isNative())) return;
  const bg = await background();
  await bg.stop();
}

export async function updateNativeTrackingHeaders(token: string | null): Promise<void> {
  if (!(await isNative())) return;
  const bg = await background();
  await bg.updateHeaders({ headers: token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : {} });
}

export function onNativeFix(cb: (fix: NativeFix) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<NativeFix>).detail);
  window.addEventListener("savour:native-fix", handler);
  return () => window.removeEventListener("savour:native-fix", handler);
}
