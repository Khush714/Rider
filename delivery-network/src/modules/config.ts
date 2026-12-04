import { db, pool } from "@/db";
import { adminUsers, compensationRules, deliveryConfig, deliveryZones, serviceAreas } from "@/db/schema";
import { eq, sql } from "drizzle-orm";
import { DEFAULT_DISPATCH_CONFIG, dispatchConfigSchema, type DispatchConfig } from "@/lib/dispatch-core";
import { hashPassword } from "@/lib/crypto";

const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 10_000;

export async function getJsonConfig<T>(key: string, fallback: T): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as T;
  const [row] = await db.select().from(deliveryConfig).where(eq(deliveryConfig.key, key)).limit(1);
  const value = (row?.value as T | undefined) ?? fallback;
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function setJsonConfig(key: string, value: unknown, by: string) {
  await db
    .insert(deliveryConfig)
    .values({ key, value, updatedBy: by })
    .onConflictDoUpdate({ target: deliveryConfig.key, set: { value, updatedBy: by, updatedAt: new Date() } });
  cache.delete(key);
}

export async function getDispatchConfig(): Promise<DispatchConfig> {
  const stored = await getJsonConfig<Partial<DispatchConfig>>("dispatch", {});
  const merged = { ...DEFAULT_DISPATCH_CONFIG, ...stored, weights: { ...DEFAULT_DISPATCH_CONFIG.weights, ...(stored.weights ?? {}) } };
  const parsed = dispatchConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_DISPATCH_CONFIG;
}

export const DEFAULT_EMERGENCY = {
  nationalEmergency: "112",
  ambulance: "108",
  police: "100",
  opsSupportPhone: null as string | null,
  opsSupportHours: "24x7",
};

/** DB objects drizzle cannot express: append-only protection for ledger, events, audit log. */
const INTEGRITY_SQL = `
CREATE OR REPLACE FUNCTION savour_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not permitted: table is append-only', TG_OP, TG_TABLE_NAME USING ERRCODE = '55000';
END; $$ LANGUAGE plpgsql;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_append_only') THEN
    CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON rider_earnings_ledger FOR EACH ROW EXECUTE FUNCTION savour_block_mutation();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'events_append_only') THEN
    CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON delivery_events FOR EACH ROW EXECUTE FUNCTION savour_block_mutation();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_append_only') THEN
    CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON delivery_audit_logs FOR EACH ROW EXECUTE FUNCTION savour_block_mutation();
  END IF;
END $$;`;

let baseline: Promise<void> | null = null;

/**
 * Idempotent bootstrap of *configuration* (never operational data):
 * integrity triggers, initial Bharuch service area, editable default dispatch/compensation settings,
 * and the first admin from ADMIN_BOOTSTRAP_* env vars when no admin exists.
 */
export function ensureBaseline(): Promise<void> {
  if (!baseline) {
    baseline = runBaseline().catch((e) => {
      baseline = null;
      throw e;
    });
  }
  return baseline;
}

async function runBaseline() {
  const lockClient = await pool.connect(); // advisory locks are session-scoped: use one dedicated connection
  await lockClient.query("SELECT pg_advisory_lock(727001)");
  try {
    await lockClient.query(INTEGRITY_SQL);
    const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(serviceAreas)) as { n: number }[];
    if (n === 0) {
      const [area] = await db
        .insert(serviceAreas)
        .values({ city: "Bharuch", state: "Gujarat", name: "Bharuch City", status: "ACTIVE", centerLat: 21.7051, centerLng: 72.9959, radiusM: 14000 })
        .returning();
      await db.insert(deliveryZones).values([
        { serviceAreaId: area.id, name: "Bharuch Core", centerLat: 21.7051, centerLng: 72.9959, radiusM: 6000 },
        { serviceAreaId: area.id, name: "Ankleshwar Road", centerLat: 21.65, centerLng: 73.0, radiusM: 7000 },
      ]);
    }
    await db.insert(deliveryConfig).values({ key: "dispatch", value: DEFAULT_DISPATCH_CONFIG, updatedBy: "baseline" }).onConflictDoNothing();
    await db.insert(deliveryConfig).values({ key: "emergency", value: DEFAULT_EMERGENCY, updatedBy: "baseline" }).onConflictDoNothing();
    const [{ r }] = (await db.select({ r: sql<number>`count(*)::int` }).from(compensationRules)) as { r: number }[];
    if (r === 0) {
      await db.insert(compensationRules).values([
        { name: "Base delivery fee", kind: "BASE", params: { amountPaise: 3000 }, priority: 10, createdBy: "baseline" },
        { name: "Distance (after 2 km)", kind: "PER_KM", params: { ratePaisePerKm: 700, freeKm: 2, includePickupDistance: true }, priority: 20, createdBy: "baseline" },
        { name: "Dinner peak (7–10 pm)", kind: "PEAK", params: { startHour: 19, endHour: 22, flatPaise: 1500, multiplierBps: 0 }, priority: 30, createdBy: "baseline" },
        { name: "Cancelled after arrival", kind: "CANCELLATION", params: { amountPaise: 2000 }, priority: 40, createdBy: "baseline" },
      ]);
    }
    const [{ a }] = (await db.select({ a: sql<number>`count(*)::int` }).from(adminUsers)) as { a: number }[];
    if (a === 0 && process.env.ADMIN_BOOTSTRAP_EMAIL && process.env.ADMIN_BOOTSTRAP_PASSWORD) {
      await db.insert(adminUsers).values({
        email: process.env.ADMIN_BOOTSTRAP_EMAIL.toLowerCase(),
        name: "Operations Admin",
        role: "SUPER_ADMIN",
        passwordHash: hashPassword(process.env.ADMIN_BOOTSTRAP_PASSWORD),
      }).onConflictDoNothing();
    }
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock(727001)");
    lockClient.release();
  }
}
