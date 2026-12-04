import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveryZones, serviceAreas } from "@/db/schema";
import { pointInRegion, type LatLng } from "@/lib/geo";

/** Finds the ACTIVE service area (and ACTIVE zone, if the area defines zones) containing a point. */
export async function resolveServiceArea(p: LatLng, onlyAreaId?: string | null) {
  const areas = await db.select().from(serviceAreas).where(onlyAreaId ? eq(serviceAreas.id, onlyAreaId) : eq(serviceAreas.status, "ACTIVE"));
  for (const a of areas) {
    if (!pointInRegion(p, a)) continue;
    const zones = await db.select().from(deliveryZones).where(and(eq(deliveryZones.serviceAreaId, a.id), eq(deliveryZones.status, "ACTIVE")));
    if (zones.length === 0) return { area: a, zoneId: null as string | null };
    const z = zones.find((z) => pointInRegion(p, z));
    if (z) return { area: a, zoneId: z.id };
  }
  return null;
}
