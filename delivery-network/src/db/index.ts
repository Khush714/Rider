import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __arenaNextJsPostgresqlDb?: NodePgDatabase;
};

function getDatabaseUrl() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  return databaseUrl;
}

function getPool() {
  if (!globalForDb.__arenaNextJsPostgresqlPool) {
    const raw = getDatabaseUrl();
    const needsSsl =
      /[?&]sslmode=(require|verify-ca|verify-full|no-verify)/i.test(raw) ||
      raw.includes("supabase.co") ||
      raw.includes("pooler.supabase.com");
    const connectionString = needsSsl ? raw.replace(/([?&])sslmode=[^&]+(&?)/i, (_m, p1, p2) => (p2 ? p1 : "")).replace(/[?&]$/, "") : raw;
    globalForDb.__arenaNextJsPostgresqlPool = new Pool({
      connectionString,
      ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
  }
  return globalForDb.__arenaNextJsPostgresqlPool;
}

function getDb() {
  if (!globalForDb.__arenaNextJsPostgresqlDb) {
    globalForDb.__arenaNextJsPostgresqlDb = drizzle(getPool());
  }
  return globalForDb.__arenaNextJsPostgresqlDb;
}

export const pool: Pool = new Proxy({} as Pool, {
  get(_target, prop, receiver) {
    const value = Reflect.get(getPool() as object, prop, receiver);
    return typeof value === "function" ? (value as Function).bind(getPool()) : value;
  },
});

export const db: NodePgDatabase = new Proxy({} as NodePgDatabase, {
  get(_target, prop, receiver) {
    const value = Reflect.get(getDb() as object, prop, receiver);
    return typeof value === "function" ? (value as Function).bind(getDb()) : value;
  },
});
