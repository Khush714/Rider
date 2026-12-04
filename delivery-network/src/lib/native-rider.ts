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

let pushHandle: any = null;
let lastToken: string | null = null;

export async function savePushToken(token: string): Promise<void> {
  if (!(await isNative())) return;
  try {
    const { riderApi } = await import("@/lib/client-api");
    await riderApi("push/token", { method: "POST", body: { token, platform: "ANDROID", deviceLabel: "Savour Rider Android" }, retries: 0 });
  } catch { /* retry on next registration */ }
}

export function getLastPushToken(): string | null {
  return lastToken;
}

export async function deletePushToken(token: string): Promise<void> {
  if (!(await isNative())) return;
  try {
    const { riderApi } = await import("@/lib/client-api");
    await riderApi("push/token", { method: "DELETE", body: { token }, retries: 0 });
  } catch { /* ignore */ }
}

export async function registerPush(tokenGetter: () => string | null): Promise<void> {
  if (!(await isNative())) return;
  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const save = async (value: string) => {
      lastToken = value;
      if (tokenGetter()) await savePushToken(value);
    };
    if (lastToken) void save(lastToken);
    if (!pushHandle) {
      await PushNotifications.addListener("registration", ({ value }) => void save(value));
      await PushNotifications.addListener("pushNotificationReceived", () => window.dispatchEvent(new Event("savour:push-received")));
      await PushNotifications.addListener("pushNotificationActionPerformed", () => window.dispatchEvent(new Event("savour:push-open")));
      pushHandle = true;
      await PushNotifications.createChannel({
        id: "savour_orders",
        name: "Savour orders",
        description: "New delivery offers and updates",
        importance: 4,
        vibration: true,
      }).catch(() => undefined);
    }
    const perm = await PushNotifications.checkPermissions();
    if (perm.receive === "denied") return;
    if (perm.receive !== "granted") {
      const asked = await PushNotifications.requestPermissions();
      if (asked.receive !== "granted") return;
    }
    await PushNotifications.register();
  } catch { /* push unavailable on this device: PWA/SSE still works */ }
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
