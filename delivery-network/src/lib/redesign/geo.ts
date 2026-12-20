export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** City road factor: straight-line distance underestimates real riding distance. */
export const ROAD_FACTOR = 1.28;

export function roadKm(a: LatLng, b: LatLng): number {
  return round(haversineKm(a, b) * ROAD_FACTOR, 2);
}

/** Average two-wheeler speed in dense city traffic, km/h. */
export const AVG_SPEED_KMH = 21;

export function rideMinutes(distanceKm: number): number {
  return Math.max(2, Math.round((distanceKm / AVG_SPEED_KMH) * 60));
}

export function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function isValidLatLng(value: unknown): value is LatLng {
  if (!value || typeof value !== "object") return false;
  const { lat, lng } = value as { lat?: unknown; lng?: unknown };
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Deterministic fallback route geometry, used only when the routing provider is
 * unreachable. It produces a plausible road-like curve between two points so the
 * map stays useful instead of blank.
 */
export function fallbackRoute(from: LatLng, to: LatLng, points = 26): [number, number][] {
  const coords: [number, number][] = [];
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  // Perpendicular offset to create a gentle arc.
  const norm = Math.hypot(dLat, dLng) || 1;
  const perpLat = (-dLng / norm) * 0.12;
  const perpLng = (dLat / norm) * 0.12;
  for (let i = 0; i <= points; i += 1) {
    const t = i / points;
    const bend = Math.sin(Math.PI * t);
    const jitter = i === 0 || i === points ? 0 : Math.sin(t * Math.PI * 5) * 0.012;
    coords.push([
      round(from.lat + dLat * t + perpLat * bend + perpLat * jitter, 6),
      round(from.lng + dLng * t + perpLng * bend + perpLng * jitter, 6),
    ]);
  }
  return coords;
}

export function boundsFor(points: LatLng[]): [[number, number], [number, number]] | null {
  if (points.length === 0) return null;
  let minLat = points[0].lat;
  let maxLat = points[0].lat;
  let minLng = points[0].lng;
  let maxLng = points[0].lng;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);
  }
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
}

/** Move a point roughly `km` away along a bearing. Used for dispatched drop points. */
export function offsetPoint(origin: LatLng, km: number, bearingDeg: number): LatLng {
  const bearing = toRad(bearingDeg);
  const latDelta = (km / 111.32) * Math.cos(bearing);
  const lngDelta = (km / (111.32 * Math.cos(toRad(origin.lat)))) * Math.sin(bearing);
  return { lat: round(origin.lat + latDelta, 6), lng: round(origin.lng + lngDelta, 6) };
}
