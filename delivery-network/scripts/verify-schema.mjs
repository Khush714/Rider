/**
 * Read-only verification that all additive migrations in migrations/ are present.
 * Run against staging/production with: DATABASE_URL=postgres://... npm run db:verify
 * Exits non-zero when any expected table, column, function or trigger is missing.
 */
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local" });

const expected = {
  tables: [
    "rider_benefit_programs", "rider_benefit_enrollments", "rider_push_tokens",
    "rider_training_progress", "rider_sos_alerts", "delivery_assignment_tasks",
    "rider_cash_handovers",
  ],
  columns: {
    delivery_riders: ["training_completed_at", "training_version", "training_score"],
    rider_payouts: ["provider_reference", "provider_status", "provider_attempted_at"],
    rider_support_tickets: ["idempotency_key", "request_hash"],
    rider_support_messages: ["idempotency_key", "request_hash"],
  },
  functions: ["savour_validate_assignment_task_member", "savour_sync_assignment_task_members", "savour_create_primary_assignment_task"],
  triggers: ["delivery_assignment_tasks_validate", "delivery_assignment_tasks_status_sync", "delivery_assignment_primary_task"],
};

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (set it in the environment or .env.local)");
  process.exit(2);
}
const files = readFileSync(new URL("../migrations/20261203_gap_schema.sql", import.meta.url), "utf8");
if (!files.includes("rider_benefit_programs")) throw new Error("migration files are incomplete");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
await client.connect();
try {
  const missing = [];
  const tables = await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
  const have = new Set(tables.rows.map((r) => r.table_name));
  for (const t of expected.tables) if (!have.has(t)) missing.push(`table public.${t}`);

  for (const [table, cols] of Object.entries(expected.columns)) {
    if (!have.has(table)) { missing.push(`table public.${table} (needed for columns)`); continue; }
    const res = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table]);
    const found = new Set(res.rows.map((r) => r.column_name));
    for (const c of cols) if (!found.has(c)) missing.push(`column public.${table}.${c}`);
  }

  const funcs = await client.query("SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace");
  const fset = new Set(funcs.rows.map((r) => r.proname));
  for (const f of expected.functions) if (!fset.has(f)) missing.push(`function public.${f}()`);

  const triggers = await client.query("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal");
  const tset = new Set(triggers.rows.map((r) => r.tgname));
  for (const t of expected.triggers) if (!tset.has(t)) missing.push(`trigger public.${t}`);

  if (missing.length) {
    console.error("Schema verification FAILED — apply the additive migrations in migrations/ first:");
    for (const m of missing) console.error(`  - ${m}`);
    process.exitCode = 1;
  } else {
    console.log("Schema verification OK — all additive migrations are present.");
  }
} finally {
  await client.end();
}
