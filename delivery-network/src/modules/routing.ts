import { z } from "zod";
import { E } from "@/lib/http";
import type { LatLng } from "@/lib/geo";

const routeResponseSchema = z.object({
  code: z.string(),
  routes: z.array(z.object({
    distance: z.number().nonnegative(),
    duration: z.number().nonnegative(),
    geometry: z.object({ coordinates: z.array(z.tuple([z.number(), z.number()])).min(2) }),
    legs: z.array(z.object({
      steps: z.array(z.object({
        distance: z.number().nonnegative(),
        duration: z.number().nonnegative(),
        name: z.string().optional().default(""),
        maneuver: z.object({
          type: z.string(),
          modifier: z.string().optional(),
          location: z.tuple([z.number(), z.number()]),
        }),
      })),
    })),
  })),
});

export type RouteResult = {
  distanceM: number;
  durationSec: number;
  geometry: [number, number][];
  steps: { instruction: string; distanceM: number; durationSec: number; lat: number; lng: number }[];
};

/** TTL cache for routing results so repeated ETA/navigation calls (e.g. customer tracking polls) don't hammer OSRM. */
const routeCache = new Map<string, { value: RouteResult; expiry: number }>();
const ROUTE_CACHE_TTL_MS = 60_000;

function routeCacheKey(from: LatLng, to: LatLng): string {
  // ~111 m precision — nearby riders share cache entries.
  const rf = Math.round(from.lat * 1000) / 1000;
  const rl = Math.round(from.lng * 1000) / 1000;
  const rt = Math.round(to.lat * 1000) / 1000;
  const rtl = Math.round(to.lng * 1000) / 1000;
  return `${rf},${rl}|${rt},${rtl}`;
}

const maneuverText = (type: string, modifier?: string) => {
  const action: Record<string, string> = {
    depart: "Start", turn: "Turn", "new name": "Continue", merge: "Merge", "on ramp": "Take the ramp",
    "off ramp": "Take the exit", fork: "Keep", "end of road": "At the end of the road", continue: "Continue",
    roundabout: "Enter the roundabout", rotary: "Enter the roundabout", arrive: "Arrive",
  };
  const direction = modifier?.replace(/_/g, " ");
  return [action[type] ?? "Continue", direction].filter(Boolean).join(" ");
};

function directionsBaseUrl() {
  const configured = process.env.ROUTING_API_URL?.trim();
  if (configured) {
    let url: URL;
    try { url = new URL(configured); } catch { throw E.unavailable("ROUTING_CONFIG_INVALID", "ROUTING_API_URL must be a valid absolute URL"); }
    if (url.protocol !== "https:" && process.env.SAVOUR_ENV !== "development" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw E.unavailable("ROUTING_CONFIG_INVALID", "ROUTING_API_URL must use HTTPS outside local development");
    }
    return configured.replace(/\/+$/, "");
  }
  if (process.env.SAVOUR_ENV === "development") return "https://router.project-osrm.org/route/v1/driving";
  throw E.unavailable("ROUTING_NOT_CONFIGURED", "Configure an OSRM-compatible ROUTING_API_URL to enable in-app directions");
}

async function fetchDirections(from: LatLng, to: LatLng): Promise<RouteResult> {
  const coordinates = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const url = new URL(`${directionsBaseUrl()}/${coordinates}`);
  url.searchParams.set("overview", "full");
  url.searchParams.set("steps", "true");
  url.searchParams.set("geometries", "geojson");
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
  } catch {
    throw E.unavailable("ROUTING_UPSTREAM_FAILED", "Routing service could not be reached");
  }
  if (!response.ok) throw E.unavailable("ROUTING_UPSTREAM_FAILED", `Routing service returned HTTP ${response.status}`);
  let payload: unknown;
  try { payload = await response.json(); } catch { throw E.unavailable("ROUTING_UPSTREAM_FAILED", "Routing service returned invalid JSON"); }
  const parsed = routeResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.code !== "Ok" || !parsed.data.routes.length) {
    throw E.unavailable("ROUTE_NOT_FOUND", "No drivable route was found for these locations");
  }
  const route = parsed.data.routes[0];
  const steps = route.legs.flatMap((leg) => leg.steps)
    .filter((step) => step.distance > 0 || step.maneuver.type === "arrive")
    .map((step) => ({
      instruction: `${maneuverText(step.maneuver.type, step.maneuver.modifier)}${step.name ? ` onto ${step.name}` : ""}`,
      distanceM: Math.round(step.distance),
      durationSec: Math.round(step.duration),
      lat: step.maneuver.location[1],
      lng: step.maneuver.location[0],
    }));
  return {
    distanceM: Math.round(route.distance),
    durationSec: Math.round(route.duration),
    geometry: route.geometry.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]),
    steps,
  };
}

/** OSRM-backed directions with a short TTL cache. Repeated calls for the same (from, to) within the TTL return the cached route. */
export async function getDirections(from: LatLng, to: LatLng): Promise<RouteResult> {
  const key = routeCacheKey(from, to);
  const now = Date.now();
  const cached = routeCache.get(key);
  if (cached && cached.expiry > now) return cached.value;
  const value = await fetchDirections(from, to);
  routeCache.set(key, { value, expiry: now + ROUTE_CACHE_TTL_MS });
  return value;
}
