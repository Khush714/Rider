/**
 * Pre-deploy guard for the notification/outbound queue claim columns.
 *
 * The worker claims queue rows using claimed_at / claim_token. If those
 * columns (and their partial indexes) do not exist in the target database,
 * the worker must not be deployed.
 *
 * Production builds run with the real DATABASE_URL. Preview/local builds
 * without a usable DATABASE_URL skip the check.
 *
 * Set APPLY_QUEUE_MIGRATIONS=1 for a one-off deployment that should apply
 * the additive, idempotent claim migrations before continuing the build.
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const EXPECTED = {
  delivery_notifications: {
    columns: ["claimed_at", "claim_token"],
    index: "delivery_notifications_claim_idx",
  },
  outbound_events: {
    columns: ["claimed_at", "claim_token"],
    index: "outbound_claim_idx",
  },
};

const MIGRATIONS = [
  "migrations/20261208_notification_queue_claims.sql",
  "migrations/20261208_outbound_queue_claims.sql",
];

const rawUrl = process.env.DATABASE_URL;
if (!rawUrl || /^["']?\[SENSITIVE\]/.test(rawUrl)) {
  console.log("[queue-schema] DATABASE_URL not available in this environment; skipping check.");
  process.exit(0);
}

let targetHost = "unparseable";
try {
  targetHost = new URL(rawUrl.replace(/^postgres(ql)?:/i, "https:")).hostname;
} catch {}
console.log(`[queue-schema] target database host: ${targetHost}`);

const needsSsl =
  /[?&]sslmode=(require|verify-ca|verify-full|no-verify)/i.test(rawUrl) ||
  rawUrl.includes("supabase.co") ||
  rawUrl.includes("pooler.supabase.com");
const connectionString = needsSsl
  ? rawUrl
      .replace(/([?&])sslmode=[^&]+(&?)/i, (_m, p1, p2) => (p2 ? p1 : ""))
      .replace(/[?&]$/, "")
  : rawUrl;

const client = new pg.Client({
  connectionString,
  connectionTimeoutMillis: 15_000,
  ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
});

function inspect() {
  return client.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
        AND column_name = ANY($2::text[])`,
    [Object.keys(EXPECTED), ["claimed_at", "claim_token"]],
  ).then(async (columns) => {
    const indexes = await client.query(
      `SELECT tablename, indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = ANY($1::text[])
          AND indexname = ANY($2::text[])`,
      [Object.keys(EXPECTED), Object.values(EXPECTED).map((v) => v.index)],
    );
    return { columns: columns.rows, indexes: indexes.rows };
  });
}

function missingFrom(found) {
  const missing = [];
  for (const [table, spec] of Object.entries(EXPECTED)) {
    for (const column of spec.columns) {
      if (!found.columns.some((c) => c.table_name === table && c.column_name === column)) {
        missing.push(`${table}.${column}`);
      }
    }
    if (!found.indexes.some((i) => i.tablename === table && i.indexname === spec.index)) {
      missing.push(`index ${spec.index}`);
    }
  }
  return missing;
}

await client.connect();
try {
  let found = await inspect();
  let missing = missingFrom(found);

  if (missing.length && process.env.APPLY_QUEUE_MIGRATIONS === "1") {
    console.log(`[queue-schema] missing: ${missing.join(", ")}. Applying additive migrations.`);
    for (const file of MIGRATIONS) {
      const sql = fs.readFileSync(path.resolve(process.cwd(), file), "utf8");
      await client.query(sql);
      console.log(`[queue-schema] applied ${file}`);
    }
    found = await inspect();
    missing = missingFrom(found);
  }

  if (missing.length) {
    console.error("[queue-schema] BLOCKED: production schema is missing queue claim objects:");
    for (const item of missing) console.error(`[queue-schema]   - ${item}`);
    console.error("[queue-schema] Apply migrations/20261208_*_queue_claims.sql, then redeploy.");
    process.exit(1);
  }

  console.log("[queue-schema] OK: claim columns and indexes are present.");
} finally {
  await client.end();
}
