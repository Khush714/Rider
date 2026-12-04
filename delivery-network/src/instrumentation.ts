export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as typeof globalThis & { __savourWorker?: NodeJS.Timeout };
  // Serverless: setInterval does not survive instance teardown and every warm instance would
  // start its own timer. Always drive the worker through POST /api/internal/tick on Vercel.
  if (process.env.VERCEL || process.env.DISABLE_EMBEDDED_WORKER === "true") return;
  if (g.__savourWorker) return;
  const { tick } = await import("@/modules/worker");
  // Local/long-running servers only. Dispatch expiry, retries, outbox and retention are
  // idempotent and safe with multiple instances thanks to row locks + SKIP LOCKED.
  g.__savourWorker = setInterval(() => void tick(), 5000);
  g.__savourWorker.unref?.();
}
