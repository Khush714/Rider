export type LatLng = { lat: number; lng: number };

const R = 6371008.8; // mean earth radius (m)
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Estimated road distance from straight-line distance (configurable circuity factor). */
export function roadEstimateM(a: LatLng, b: LatLng, circuity: number): number {
  return Math.round(haversineM(a, b) * circuity);
}

export function etaSeconds(roadMeters: number, avgSpeedKmph: number): number {
  return Math.round(roadMeters / ((avgSpeedKmph * 1000) / 3600));
}

/** Ray-casting point-in-polygon. polygon = [[lat,lng],...] */
export function pointInPolygon(p: LatLng, polygon: [number, number][]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const intersect = yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export type Region = { centerLat: number; centerLng: number; radiusM: number; polygon?: [number, number][] | null };

export function pointInRegion(p: LatLng, r: Region): boolean {
  if (r.polygon && r.polygon.length >= 3) return pointInPolygon(p, r.polygon);
  return haversineM(p, { lat: r.centerLat, lng: r.centerLng }) <= r.radiusM;
}

export function boundingBox(c: LatLng, radiusM: number) {
  const dLat = (radiusM / R) * (180 / Math.PI);
  const dLng = dLat / Math.max(0.01, Math.cos(rad(c.lat)));
  return { minLat: c.lat - dLat, maxLat: c.lat + dLat, minLng: c.lng - dLng, maxLng: c.lng + dLng };
}

export function validCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0)
  );
}

export function googleMapsNavUrl(dest: LatLng, mode: "two_wheeler" | "driving" | "bicycling" = "two_wheeler") {
  const template = process.env.NAVIGATION_URL_TEMPLATE;
  if (template) {
    const raw = template
      .replaceAll("{lat}", encodeURIComponent(String(dest.lat)))
      .replaceAll("{lng}", encodeURIComponent(String(dest.lng)))
      .replaceAll("{mode}", encodeURIComponent(mode));
    const url = new URL(raw);
    if (url.protocol !== "https:") throw new Error("NAVIGATION_URL_TEMPLATE must use HTTPS");
    return url.toString();
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${dest.lat},${dest.lng}&travelmode=${mode}`;
}
