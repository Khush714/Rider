
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api, ApiError } from "./api";

const QUEUE_KEY = "savour_rider_action_queue";

export type QueuedAction = {
  key: string;
  path: string;
  method: string;
  body?: unknown;
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
};

/** The request is saved locally; it will be retried with the same idempotency key. */
export class QueuedError extends Error {
  constructor() {
    super("Saved on this device. We'll retry when you're back online.");
  }
}

async function readQueue(): Promise<QueuedAction[]> {
  const raw = await AsyncStorage.getItem(QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedAction[]) : [];
  } catch {
    return [];
  }
}

async function writeQueue(items: QueuedAction[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(items));
}

async function upsert(action: QueuedAction): Promise<void> {
  const items = await readQueue();
  const existing = items.find((a) => a.key === action.key);
  if (existing) return;
  await writeQueue([...items, action]);
}

async function remove(key: string): Promise<void> {
  const items = await readQueue();
  await writeQueue(items.filter((a) => a.key !== key));
}

export async function clearQueue(): Promise<void> {
  await AsyncStorage.removeItem(QUEUE_KEY);
}

async function backoff(key: string, attempts: number): Promise<void> {
  const delay = Math.min(60_000 * 2 ** attempts, 15 * 60_000);
  const items = await readQueue();
  const next = items.map((a) =>
    a.key === key ? { ...a, attempts: attempts + 1, nextAttemptAt: Date.now() + delay } : a
  );
  await writeQueue(next);
}

const inflight = new Map<string, Promise<unknown>>();

async function doFlush<T>(key: string): Promise<T> {
  const action = (await readQueue()).find((a) => a.key === key);
  if (!action) throw new Error("Queued action is no longer available.");

  try {
    const result = await api<T>(action.path, {
      method: action.method,
      body: action.body,
      idem: action.key,
    });
    await remove(key);
    return result;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      await clearQueue();
      throw e;
    }
    // Network failure or server-side error: keep the item and retry later.
    if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) {
      await backoff(action.key, action.attempts);
      throw new QueuedError();
    }
    // Permanent client error: drop it so it cannot block the queue forever.
    await remove(key);
    throw e;
  }
}

function flushKey<T>(key: string): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = doFlush<T>(key).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Persist first, then try immediately. Never lose the action on a dead network. */
export async function sendAction<T>(
  path: string,
  opts: { method?: string; body?: unknown; idem: string }
): Promise<T> {
  const method = opts.method ?? (opts.body ? "POST" : "GET");
  await upsert({
    key: opts.idem,
    path,
    method,
    body: opts.body,
    attempts: 0,
    nextAttemptAt: Date.now(),
    createdAt: Date.now(),
  });
  return flushKey<T>(opts.idem);
}

/** Retry every due action. Called on app start, on foreground and on each poll. */
export async function flushActions(): Promise<number> {
  const now = Date.now();
  const due = (await readQueue()).filter((a) => a.nextAttemptAt <= now);
  let sent = 0;
  for (const action of due) {
    try {
      await flushKey(action.key);
      sent += 1;
    } catch (e) {
      // A bad queued action must never block loading the rest of the app.
      // Only an expired session needs to bubble up to the caller.
      if (e instanceof ApiError && e.status === 401) throw e;
      continue;
    }
  }
  return sent;
}

export async function pendingActions(): Promise<number> {
  return (await readQueue()).length;
}
