"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFail, riderApi, riderToken } from "@/lib/client-api";
import { haversineM } from "@/lib/geo";

export type Fix = { lat: number; lng: number; accuracy: number; speedMps?: number; heading?: number; battery?: number; recordedAt: string };
export type GpsState = "off" | "acquiring" | "ok" | "denied" | "unavailable";

const BUF_KEY = "savour_loc_buf";
const readBuf = (): any[] => { try { return JSON.parse(localStorage.getItem(BUF_KEY) ?? "[]"); } catch { return []; } };
const writeBuf = (b: any[]) => { try { localStorage.setItem(BUF_KEY, JSON.stringify(b.slice(-300))); } catch { /* storage full */ } };

// Local demo: when set, every GPS fix uses this point instead of the device.
// Needed because the seed data lives in Bharuch while the demo machine may not,
// and the server correctly rejects availability outside the service area.
// Guard: a production build must NEVER use a fake location, even if the variable leaks into its env.
const DEMO_GPS = (() => {
  if (process.env.NODE_ENV === "production") return null;
  const raw = process.env.NEXT_PUBLIC_DEMO_GPS?.trim();
  if (!raw) return null;
  const [lat, lng] = raw.split(",").map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
})();

function demoFix(): Fix | null {
  return DEMO_GPS ? { lat: DEMO_GPS.lat, lng: DEMO_GPS.lng, accuracy: 15, speedMps: 0, heading: 0, recordedAt: new Date().toISOString() } : null;
}

export function hasDemoGps(): boolean {
  return !!DEMO_GPS;
}

/**
 * Capacitor native tracking bridge. Uses the Android foreground service so GPS keeps
 * arriving with the screen off, and posts points natively to the same authenticated API.
 */
export function useNativeRider(o: { enabled: boolean; active: boolean; activeSec: number; idleSec: number; token: string | null }) {
  const [native, setNative] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [gps, setGps] = useState<GpsState>("off");

  useEffect(() => {
    let alive = true;
    void import("@/lib/native-rider").then((m) => { if (alive) void m.isNative().then((v) => { if (alive) setNative(v); }); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!native) return;
    let alive = true;
    let off: (() => void) | undefined;
    void import("@/lib/native-rider").then(({ onNativeFix }) => {
      if (!alive) return;
      off = onNativeFix((f) => { setFix(f); setGps("ok"); });
    });
    return () => { alive = false; off?.(); };
  }, [native]);

  useEffect(() => {
    if (!native || !o.enabled || !o.token || hasDemoGps()) return;
    let alive = true;
    setGps("acquiring");
    void import("@/lib/native-rider").then(async ({ startNativeTracking, stopNativeTracking, updateNativeTrackingHeaders }) => {
      try {
        await startNativeTracking({ active: o.active, activeSec: o.activeSec, idleSec: o.idleSec, tokenGetter: () => o.token! });
        if (alive) setGps("ok");
      } catch {
        if (alive) setGps("denied");
      }
    });
    return () => { alive = false; void import("@/lib/native-rider").then((m) => m.stopNativeTracking()).catch(() => undefined); };
  }, [native, o.enabled, o.token, o.active, o.activeSec, o.idleSec]);

  useEffect(() => {
    if (!native || !o.token) return;
    void import("@/lib/native-rider").then((m) => m.updateNativeTrackingHeaders(o.token)).catch(() => undefined);
  }, [native, o.token]);

  return { native, fix, gps, pending: 0, drift: null, getFix: () => currentFix(20000, fix) };
}

export function useNetwork() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
}

export function currentFix(maxAgeMs = 0, last?: Fix | null): Promise<Fix> {
  const demo = demoFix();
  if (demo) return Promise.resolve(demo);
  if (last && Date.now() - new Date(last.recordedAt).getTime() < maxAgeMs) return Promise.resolve(last);
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new ApiFail(0, "GPS_UNAVAILABLE", "This device has no GPS"));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, recordedAt: new Date(p.timestamp).toISOString() }),
      (e) => reject(new ApiFail(0, e.code === 1 ? "GPS_DENIED" : "GPS_UNAVAILABLE", e.code === 1 ? "Location permission is off. Enable it in browser settings." : "Could not get a GPS fix. Move to open sky and retry.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 },
    );
  });
}

/**
 * Permission-based tracking. Runs ONLY while `enabled` (rider is online or on a delivery); stops immediately when offline.
 * Points are buffered locally (survives reload) and uploaded in batches with retry/backoff.
 * Web limitation: browsers may suspend GPS when the screen is off/backgrounded – a native Android client with a foreground
 * service is required for background tracking (see docs/NATIVE_ANDROID.md).
 */
export function useTracking(o: { enabled: boolean; active: boolean; activeSec: number; idleSec: number }) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [gps, setGps] = useState<GpsState>("off");
  const [pending, setPending] = useState(0);
  const fixRef = useRef<Fix | null>(null);
  const lastPush = useRef(0);
  const prevFix = useRef<Fix | null>(null);
  const battery = useRef<number | null>(null);
  const failures = useRef(0);
  const flushing = useRef(false);
  const [drift, setDrift] = useState<null | { reason: string; at: string }>(null);

  // Max plausible speed for a 2-wheeler delivery rider (30 m/s ≈ 108 kmph).
  const MAX_SPEED_MPS = 30;
  // Max plausible distance between consecutive fixes at the active interval (500 m).
  const MAX_JUMP_M = 500;

  useEffect(() => {
    (navigator as any).getBattery?.().then((b: any) => { battery.current = Math.round(b.level * 100); b.addEventListener("levelchange", () => { battery.current = Math.round(b.level * 100); }); }).catch(() => undefined);
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current || !riderToken.get()) return;
    const buf = readBuf();
    setPending(buf.length);
    if (!buf.length || !navigator.onLine) return;
    flushing.current = true;
    try {
      const batch = buf.slice(0, 60);
      const res = await riderApi<{ accepted: number; tracking: boolean }>("location", { method: "POST", body: { points: batch }, retries: 0 });
      writeBuf(readBuf().slice(batch.length));
      failures.current = 0;
      void res;
    } catch (e) {
      failures.current++;
      if (e instanceof ApiFail && e.status === 422) writeBuf(readBuf().slice(60)); // invalid batch: do not loop forever
    } finally { flushing.current = false; setPending(readBuf().length); }
  }, []);

  useEffect(() => {
    if (!o.enabled) { setGps("off"); return; }
    const demo = demoFix();
    if (demo) {
      setGps("ok");
      const push = () => {
        const f = demoFix()!;
        fixRef.current = f; setFix(f);
        const b = readBuf();
        b.push({ lat: f.lat, lng: f.lng, accuracy: f.accuracy, recordedAt: f.recordedAt });
        writeBuf(b); setPending(b.length);
      };
      push();
      const every = (o.active ? o.activeSec : o.idleSec) * 1000;
      const t = setInterval(() => { push(); void flush(); }, every);
      const onOnline = () => void flush();
      window.addEventListener("online", onOnline);
      return () => { clearInterval(t); window.removeEventListener("online", onOnline); };
    }
    if (!("geolocation" in navigator)) { setGps("unavailable"); return; }
    setGps("acquiring");
    const minGap = (o.active ? o.activeSec : o.idleSec) * 1000 * 0.8;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const f: Fix = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracy: p.coords.accuracy,
          speedMps: p.coords.speed ?? undefined,
          heading: p.coords.heading ?? undefined,
          battery: battery.current ?? undefined,
          recordedAt: new Date(p.timestamp).toISOString(),
        };
        // GPS drift detection: flag implausible speed or position jumps.
        const prev = prevFix.current;
        if (prev) {
          const distM = haversineM(prev, f);
          const dtSec = Math.max(1, (new Date(f.recordedAt).getTime() - new Date(prev.recordedAt).getTime()) / 1000);
          const impliedSpeedMps = distM / dtSec;
          const gpsSpeedMps = f.speedMps ?? 0;
          if (impliedSpeedMps > MAX_SPEED_MPS || gpsSpeedMps > MAX_SPEED_MPS || distM > MAX_JUMP_M) {
            setDrift({ reason: `GPS drift detected (${Math.round(impliedSpeedMps * 3.6)} km/h implied, ${Math.round(distM)} m jump)`, at: f.recordedAt });
          }
        }
        prevFix.current = f;
        fixRef.current = f; setFix(f); setGps("ok");
        if (Date.now() - lastPush.current >= minGap) {
          lastPush.current = Date.now();
          const b = readBuf();
          b.push({ lat: f.lat, lng: f.lng, accuracy: Math.round(f.accuracy), speed: p.coords.speed ?? undefined, heading: p.coords.heading ?? undefined, battery: battery.current ?? undefined, recordedAt: f.recordedAt });
          writeBuf(b); setPending(b.length);
        }
      },
      (e) => setGps(e.code === 1 ? "denied" : "unavailable"),
      { enableHighAccuracy: o.active, maximumAge: o.active ? 2000 : 15000, timeout: 20000 },
    );
    const every = (o.active ? o.activeSec : o.idleSec) * 1000;
    const t = setInterval(() => { const backoff = Math.min(failures.current, 5); if (backoff === 0 || Math.random() < 1 / (backoff + 1)) void flush(); }, every);
    const onOnline = () => void flush();
    window.addEventListener("online", onOnline);
    let wake: any = null;
    if (o.active) (navigator as any).wakeLock?.request?.("screen").then((w: any) => { wake = w; }).catch(() => undefined);
    return () => { navigator.geolocation.clearWatch(id); clearInterval(t); window.removeEventListener("online", onOnline); wake?.release?.().catch(() => undefined); };
  }, [o.enabled, o.active, o.activeSec, o.idleSec, flush]);

  // When tracking stops, drop any unsent points: nothing is collected or retained client-side while offline.
  useEffect(() => { if (!o.enabled) { writeBuf([]); setPending(0); } }, [o.enabled]);

  const getFix = useCallback(() => currentFix(20000, fixRef.current), []);
  return { fix, gps, pending, drift, getFix };
}

/** Authenticated realtime channel with reconnect, dedupe (monotonic ids) and resume. Falls back to polling in the caller. */
export function useRiderStream(enabled: boolean, onEvent: (e: any) => void) {
  const [connected, setConnected] = useState(false);
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let lastId = 0;
    let delay = 2000;
    const ctrl = new AbortController();
    (async () => {
      while (!stop) {
        try {
          const res = await fetch("/api/rider/stream", { headers: { Authorization: `Bearer ${riderToken.get()}`, ...(lastId ? { "Last-Event-ID": String(lastId) } : {}) }, signal: ctrl.signal, cache: "no-store" });
          if (!res.ok || !res.body) throw new Error(String(res.status));
          setConnected(true); delay = 2000;
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i); buf = buf.slice(i + 2);
              const id = /^id: (\d+)/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
              if (id && data && Number(id) > lastId) { lastId = Number(id); try { cb.current(JSON.parse(data)); } catch { /* ignore malformed */ } }
            }
          }
        } catch { /* reconnect */ }
        setConnected(false);
        if (stop) break;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 1.7, 30000);
      }
    })();
    return () => { stop = true; ctrl.abort(); setConnected(false); };
  }, [enabled]);
  return connected;
}
