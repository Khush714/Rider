import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { riderAvailability, riderCurrentLocation, riderLocations, serviceAreas } from "@/db/schema";
import { ACTIVE_AVAILABILITY, type AvailabilityStatus } from "@/lib/constants";
import { E, log, parse } from "@/lib/http";
import { haversineM, pointInRegion } from "@/lib/geo";
import { canManualAvailability } from "@/lib/state-machine";
import { audit } from "./core";
import { getDispatchConfig } from "./config";
import { dispatchTask, releaseOpenOfferTx } from "./dispatch";
import { setRiderStatusTx } from "./rider-state";
import type { RiderAuth } from "./auth";

export const locationPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000).nullish(),
  speed: z.number().min(0).max(120).nullish(),
  heading: z.number().min(0).max(360).nullish(),
  battery: z.number().int().min(0).max(100).nullish(),
  recordedAt: z.union([z.string().datetime(), z.number()]).optional(),
});
export type LocationPoint = z.infer<typeof locationPointSchema>;

export const locationBatchSchema = z.object({ points: z.array(locationPointSchema).min(1).max(60) });

// Native background-geolocation plugins POST one Location object from the OS, using
// latitude/longitude and a `time` field. Accept that shape so tracking continues when
// the WebView is suspended, while keeping the browser API unchanged.
export const nativeLocationSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(100_000).nullish(),
    speed: z.number().min(0).max(120).nullish(),
    heading: z.number().min(0).max(360).nullish(),
    bearing: z.number().min(0).max(360).nullish(),
    battery: z.number().int().min(0).max(100).nullish(),
    time: z.number().nullable().optional(),
    recordedAt: z.union([z.string().datetime(), z.number()]).optional(),
    source: z.string().optional(),
    id: z.number().optional(),
    status: z.string().optional(),
  })
  .transform((p) => ({
    lat: p.latitude,
    lng: p.longitude,
    accuracy: p.accuracy,
    speed: p.speed,
    heading: p.heading ?? p.bearing,
    battery: p.battery,
    recordedAt: p.recordedAt ?? p.time ?? undefined,
  }));

export function normaliseLocationBatch(input: unknown) {
  const batch = locationBatchSchema.safeParse(input);
  if (batch.success) return batch.data;
  const single = nativeLocationSchema.safeParse(input);
  if (single.success) return { points: [single.data] };
  return parse(locationBatchSchema, input);
}

const MAX_SPEED_MPS = 55; // ~200 km/h: faster implies a GPS jump or spoofing

export async function ingestLocations(riderId: string, input: unknown, opts: { allowOffline?: boolean } = {}) {
  const { points } = normaliseLocationBatch(input);
  const cfg = await getDispatchConfig();
  const [av] = await db.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId));
  const rejected: { index: number; reason: string }[] = [];
  const base = { trackingIntervalSec: cfg.trackingIntervalIdleSec, activeIntervalSec: cfg.trackingIntervalActiveSec };
  if (!av || (av.status === "OFFLINE" && !opts.allowOffline)) {
    // Privacy: location is never recorded while the rider is offline.
    return { accepted: 0, rejected: points.map((_, i) => ({ index: i, reason: "TRACKING_NOT_PERMITTED_WHILE_OFFLINE" })), ...base, tracking: false };
  }
  const now = Date.now();
  const [cur] = await db.select().from(riderCurrentLocation).where(eq(riderCurrentLocation.riderId, riderId));
  const decorated = points
    .map((p, index) => ({ p, index, at: p.recordedAt === undefined ? now : new Date(p.recordedAt).getTime() }))
    .sort((a, b) => a.at - b.at);
  const rows: (typeof riderLocations.$inferInsert)[] = [];
  let prev = cur ? { lat: cur.lat, lng: cur.lng, at: cur.recordedAt.getTime() } : null;
  const activeTask = ACTIVE_AVAILABILITY.includes(av.status as AvailabilityStatus) ? av.activeTaskId : null;
  for (const { p, index, at } of decorated) {
    if (Number.isNaN(at)) { rejected.push({ index, reason: "INVALID_TIMESTAMP" }); continue; }
    if (at > now + 60_000) { rejected.push({ index, reason: "TIMESTAMP_IN_FUTURE" }); continue; }
    if (at < now - 24 * 3600_000) { rejected.push({ index, reason: "TOO_OLD" }); continue; }
    if (p.lat === 0 && p.lng === 0) { rejected.push({ index, reason: "NULL_ISLAND" }); continue; }
    if (prev && at > prev.at) {
      const d = haversineM(prev, p);
      if (d > 300 && d / ((at - prev.at) / 1000) > MAX_SPEED_MPS) { rejected.push({ index, reason: "IMPLAUSIBLE_SPEED" }); continue; }
    }
    prev = { lat: p.lat, lng: p.lng, at };
    rows.push({ riderId, taskId: activeTask, lat: p.lat, lng: p.lng, accuracyM: p.accuracy ?? null, speedMps: p.speed ?? null, heading: p.heading ?? null, batteryPct: p.battery ?? null, recordedAt: new Date(at) });
  }
  if (rows.length) {
    await db.insert(riderLocations).values(rows);
    const newest = rows[rows.length - 1];
    await db
      .insert(riderCurrentLocation)
      .values({ riderId, lat: newest.lat, lng: newest.lng, accuracyM: newest.accuracyM, heading: newest.heading, recordedAt: newest.recordedAt as Date })
      .onConflictDoUpdate({
        target: riderCurrentLocation.riderId,
        set: { lat: newest.lat, lng: newest.lng, accuracyM: newest.accuracyM, heading: newest.heading, recordedAt: newest.recordedAt as Date, receivedAt: new Date() },
        setWhere: sql`${riderCurrentLocation.recordedAt} < excluded.recorded_at`,
      });
    await db.update(riderAvailability).set({ lastSeenAt: new Date() }).where(eq(riderAvailability.riderId, riderId));
  }
  return { accepted: rows.length, rejected, ...base, tracking: true };
}

export async function getAvailability(riderId: string) {
  const [a] = await db.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId));
  return a ?? null;
}

export async function setAvailability(auth: RiderAuth, to: AvailabilityStatus, location: unknown, ip: string) {
  const { rider, riderId } = auth;
  if (to === "AVAILABLE") {
    if (!rider.locationConsentAt) throw E.unprocessable("LOCATION_CONSENT_REQUIRED", "Location consent is required before going online");
    if (!location) throw E.unprocessable("LOCATION_REQUIRED", "Enable GPS and allow location access to go online");
    // Validate BEFORE ingesting: a rejected fix must never become the rider's "current" location.
    const pt = parse(locationPointSchema, location);
    const cfg = await getDispatchConfig();
    if ((pt.accuracy ?? 0) > cfg.maxLocationAccuracyM * 2) throw E.unprocessable("GPS_TOO_INACCURATE", `GPS accuracy is too low (${Math.round(pt.accuracy ?? 0)} m). Move outdoors and retry.`);
    if (!rider.serviceAreaId) throw E.unprocessable("NO_SERVICE_AREA", "No operating area has been assigned to your account");
    const [area] = await db.select().from(serviceAreas).where(eq(serviceAreas.id, rider.serviceAreaId));
    if (!area || area.status !== "ACTIVE") throw E.unprocessable("SERVICE_AREA_PAUSED", "Your service area is not accepting deliveries right now");
    if (!pointInRegion(pt, area)) throw E.unprocessable("OUTSIDE_SERVICE_AREA", `You are outside the ${area.name} service area`);
    const res = await ingestLocations(riderId, { points: [location] }, { allowOffline: true });
    if (!res.accepted) throw E.unprocessable("LOCATION_INVALID", "Could not use your current location. Move to open sky and retry.", res.rejected);
  }
  let releasedTask: string | null = null;
  const out = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(riderAvailability).where(eq(riderAvailability.riderId, riderId)).for("update");
    const from = row.status as AvailabilityStatus;
    if (from === to) return { status: from, pendingOffline: row.goOfflineAfterTask };
    if (ACTIVE_AVAILABILITY.includes(from)) {
      if (to === "OFFLINE") {
        await tx.update(riderAvailability).set({ goOfflineAfterTask: true }).where(eq(riderAvailability.riderId, riderId));
        return { status: from, pendingOffline: true };
      }
      throw E.conflict("ACTIVE_DELIVERY", "Finish your current delivery first");
    }
    if (!canManualAvailability(from, to)) throw E.conflict("INVALID_TRANSITION", `Cannot go from ${from} to ${to}`);
    if (to !== "AVAILABLE") releasedTask = await releaseOpenOfferTx(tx, riderId, to === "OFFLINE" ? "WENT_OFFLINE" : "WENT_UNAVAILABLE");
    await setRiderStatusTx(tx, riderId, to, { reason: "RIDER_REQUEST" });
    await audit(tx, { actorType: "RIDER", actorId: riderId, action: `availability.${to.toLowerCase()}`, entityType: "rider", entityId: riderId, ip });
    return { status: to, pendingOffline: false };
  });
  if (releasedTask) {
    try { await dispatchTask(releasedTask, { force: true }); } catch (error) {
      log("error", "dispatch.availability_redispatch_failed", { taskId: releasedTask, err: error instanceof Error ? error.message : String(error) });
    }
  }
  return out;
}
