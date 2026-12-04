import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { api } from "./api";

const TASK = "savour-rider-location";
const BUF = "loc_buffer";
const MAX = 200;

type Pt = { id: string; lat: number; lng: number; acc: number | null; ts: number };
type LocationAck = { ackIds?: string[]; serverTime?: number; nextIntervalMs?: number };

let activeOnDelivery: boolean | null = null;
let flushing: Promise<void> | null = null;
let lastFlushAt = 0;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

async function readBuffer(): Promise<Pt[]> {
  const raw = await AsyncStorage.getItem(BUF);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Partial<Pt>[];
    // Migrate points written before client point ids existed.
    return parsed.map((p) => ({
      id: p.id ?? newId(),
      lat: p.lat as number,
      lng: p.lng as number,
      acc: p.acc ?? null,
      ts: p.ts as number,
    }));
  } catch {
    return [];
  }
}

async function writeBuffer(points: Pt[]): Promise<void> {
  await AsyncStorage.setItem(BUF, JSON.stringify(points.slice(-MAX)));
}

/**
 * Upload buffered points. Only points acknowledged by the server are removed.
 * A failed upload keeps the whole buffer for the next tick — never discard it
 * just because tracking was (re)started or the app refreshed.
 */
export async function flush(): Promise<void> {
  if (Platform.OS === "web") return;
  if (flushing) return flushing;

  flushing = (async () => {
    const points = await readBuffer();
    if (!points.length) return;
    try {
      const ack = await api<LocationAck>("/rider/location", { body: { points } });
      const acked = new Set(ack.ackIds ?? points.map((p) => p.id));
      await writeBuffer(points.filter((p) => !acked.has(p.id)));
      lastFlushAt = Date.now();
    } catch {
      // Keep buffer; retried on the next flush tick.
    }
  })().finally(() => {
    flushing = null;
  });

  return flushing;
}

if (Platform.OS !== "web") {
  TaskManager.defineTask(TASK, async ({ data, error }) => {
    if (error || !data) return;
    const locs = (data as { locations: Location.LocationObject[] }).locations;
    const buf = await readBuffer();
    for (const l of locs) {
      buf.push({
        id: newId(),
        lat: l.coords.latitude,
        lng: l.coords.longitude,
        acc: l.coords.accuracy ?? null,
        ts: l.timestamp,
      });
    }
    await writeBuffer(buf);
    await flush();
  });
}

export async function ensurePermission(): Promise<"granted" | "denied"> {
  // The local demo backend accepts a server-side demo location; the web build has
  // no background-tracking task, so allow going online from the browser.
  if (Platform.OS === "web") return "granted";
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== "granted") return "denied";
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.status === "granted" ? "granted" : "denied";
}

function trackingOptions(onDelivery: boolean): Location.LocationTaskOptions {
  return {
    accuracy: onDelivery ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval: onDelivery ? 10_000 : 30_000,
    distanceInterval: onDelivery ? 20 : 75,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: "Savour Rider is sharing your location",
      notificationBody: onDelivery ? "Active delivery" : "You are online",
    },
  };
}

/**
 * Idempotent tracking setter. Safe to call on every 8–20s refresh: when the
 * desired state is unchanged it does nothing, so the buffer and the background
 * task are never torn down by a poll.
 */
export async function ensureTracking(onDelivery: boolean): Promise<void> {
  if (Platform.OS === "web") return;
  const running = await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false);

  if (running && activeOnDelivery === onDelivery) {
    // Still flush opportunistically, but never clear the buffer here.
    if (Date.now() - lastFlushAt > 30_000) await flush();
    return;
  }

  if (running) await Location.stopLocationUpdatesAsync(TASK);
  await Location.startLocationUpdatesAsync(TASK, trackingOptions(onDelivery));
  activeOnDelivery = onDelivery;
  await flush();
}

/** Backwards-compatible alias for older callers. */
export const startTracking = ensureTracking;

/** Stop background updates. Tries one final upload; keeps unsent points on failure. */
export async function stopTracking(): Promise<void> {
  activeOnDelivery = null;
  if (Platform.OS === "web") return;
  if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) {
    await Location.stopLocationUpdatesAsync(TASK);
  }
  await flush();
}

/** Only call on explicit logout / account deactivation. */
export async function clearBuffer(): Promise<void> {
  await AsyncStorage.removeItem(BUF);
}
