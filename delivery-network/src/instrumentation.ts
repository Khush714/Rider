export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as typeof globalThis & { __savourWorker?: NodeJS.Timeout };
  if (g.__savourWorker || process.env.DISABLE_EMBEDDED_WORKER === "true") return;
  const { tick } = await import("@/modules/worker");
  // Dispatch expiry, retries, outbox, retention. Safe to run on every instance (row locks + SKIP LOCKED);
  // set DISABLE_EMBEDDED_WORKER=true and call POST /api/internal/tick from a scheduler to run it externally.
  g.__savourWorker = setInterval(() => void tick(), 5000);
  g.__savourWorker.unref?.();
}
