/**
 * Cookie-free session helpers.
 *
 * The app authenticates with an httpOnly cookie when the browser allows it. In
 * embedded frames (and other third-party or hardened contexts) cookies may be
 * dropped, so the same session token is also kept in localStorage and sent as
 * `Authorization: Bearer <token>`. Both paths are validated server-side against
 * the same session record.
 */

const STORAGE_KEY = "savour.rider.session";

function storage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSessionToken(): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const value = store.getItem(STORAGE_KEY);
    return value && value.length >= 32 ? value : null;
  } catch {
    return null;
  }
}

export function storeSessionToken(token: string | null): void {
  const store = storage();
  if (!store) return;
  try {
    if (token) store.setItem(STORAGE_KEY, token);
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, sandboxed frames) — the cookie
    // session still works in that case.
  }
}

export function clearSessionToken(): void {
  storeSessionToken(null);
}
