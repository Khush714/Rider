import { haversineM } from "./geo";

export type ProximityInput = {
  location?: { lat: number; lng: number; accuracy?: number | null; recordedAt?: Date | null } | null;
  target: { lat: number; lng: number };
  toleranceM: number;
  maxAgeSec: number;
  maxAccuracyM: number;
  exception?: { code: string; note?: string } | null;
  now?: Date;
};

export type ProximityResult =
  | { ok: true; distanceM: number | null; flagged: null | { code: string; note?: string; reason: "NO_FIX" | "POOR_ACCURACY" | "TOO_FAR" } }
  | { ok: false; error: "LOCATION_REQUIRED" | "TOO_FAR"; distanceM: number | null; toleranceM: number };

/**
 * GPS is never a rigid gate: a fresh, accurate fix within tolerance passes cleanly;
 * otherwise the rider may proceed only through an explicit, flagged (and audited) exception.
 */
export function evaluateProximity(i: ProximityInput): ProximityResult {
  const now = i.now ?? new Date();
  const loc = i.location;
  const fresh = !!loc && (!loc.recordedAt || (now.getTime() - loc.recordedAt.getTime()) / 1000 <= i.maxAgeSec);
  const accurate = !!loc && (loc.accuracy == null || loc.accuracy <= i.maxAccuracyM);
  if (!loc || !fresh || !accurate) {
    if (i.exception) return { ok: true, distanceM: null, flagged: { ...i.exception, reason: !loc || !fresh ? "NO_FIX" : "POOR_ACCURACY" } };
    return { ok: false, error: "LOCATION_REQUIRED", distanceM: null, toleranceM: i.toleranceM };
  }
  const dist = Math.round(haversineM(loc, i.target));
  const effective = i.toleranceM + Math.min(loc.accuracy ?? 0, 100);
  if (dist <= effective) return { ok: true, distanceM: dist, flagged: null };
  if (i.exception) return { ok: true, distanceM: dist, flagged: { ...i.exception, reason: "TOO_FAR" } };
  return { ok: false, error: "TOO_FAR", distanceM: dist, toleranceM: i.toleranceM };
}
