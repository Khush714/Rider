
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

// Normalise once: a trailing slash here plus the leading slash on every path
// produces `//rider/...`, which many routers treat as a different (404) route.
const BASE = (process.env.EXPO_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const KEY = "savour_rider_token";
const REFRESH_KEY = "savour_rider_refresh_token";

export class ApiError extends Error {
  constructor(public status: number, public code: string, msg: string) {
    super(msg);
  }
}

// Native uses SecureStore. Web uses browser localStorage.
export const session = {
  get: async (): Promise<string | null> => {
    if (Platform.OS === "web") return localStorage.getItem(KEY);
    return SecureStore.getItemAsync(KEY);
  },

  getRefresh: async (): Promise<string | null> => {
    if (Platform.OS === "web") return localStorage.getItem(REFRESH_KEY);
    return SecureStore.getItemAsync(REFRESH_KEY);
  },

  set: async (token: string, refresh?: string): Promise<void> => {
    if (Platform.OS === "web") {
      localStorage.setItem(KEY, token);
      if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
      return;
    }
    await SecureStore.setItemAsync(KEY, token);
    if (refresh) await SecureStore.setItemAsync(REFRESH_KEY, refresh);
  },

  clear: async (): Promise<void> => {
    if (Platform.OS === "web") {
      localStorage.removeItem(KEY);
      localStorage.removeItem(REFRESH_KEY);
      return;
    }
    await SecureStore.deleteItemAsync(KEY).catch(() => {});
    await SecureStore.deleteItemAsync(REFRESH_KEY).catch(() => {});
  },
};

// Refresh without going through api() to avoid recursion on 401.
async function refreshAccess(): Promise<boolean> {
  if (!BASE) return false;
  const refresh = await session.getRefresh();
  if (!refresh) return false;

  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(`${BASE}/rider/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: refresh }),
      signal: ctl.signal,
    });
    if (!res.ok) return false;
    const j = await res.json().catch(() => null);
    if (!j?.token) return false;
    await session.set(j.token as string, j.refreshToken as string | undefined);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(to);
  }
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; idem?: string } = {},
  allowRefresh = true
): Promise<T> {
  if (!BASE) {
    throw new ApiError(0, "NOT_CONFIGURED", "EXPO_PUBLIC_API_URL is not set");
  }

  const token = await session.get();
  const method = opts.method ?? (opts.body ? "POST" : "GET");
  const url = BASE + path;
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 15000);

  try {
    const res = await fetch(url, {
      method,
      signal: ctl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.idem ? { "Idempotency-Key": opts.idem } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });

    if (res.status === 401 && allowRefresh) {
      clearTimeout(to);
      if (await refreshAccess()) return api<T>(path, opts, false);
      await session.clear();
    }

    const j = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new ApiError(
        res.status,
        j.code ?? "ERROR",
        j.message ?? (res.status === 401
          ? "Session expired — please sign in again."
          : res.status === 404
            ? `404: ${method} ${path} not found — check EXPO_PUBLIC_API_URL and the backend routes.`
            : `${method} ${path} failed (${res.status})`)
      );
    }

    return j as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, "NETWORK", "No connection. Check your internet and try again.");
  } finally {
    clearTimeout(to);
  }
}

export type Status =
  | "OFFLINE"
  | "AVAILABLE"
  | "ASSIGNED"
  | "ARRIVING_AT_RESTAURANT"
  | "AT_RESTAURANT"
  | "PICKUP_CONFIRMED"
  | "DELIVERING"
  | "TEMPORARILY_UNAVAILABLE";

export type Rider = {
  id: string;
  fullName: string;
  onboarding: "INCOMPLETE" | "PENDING" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DEACTIVATED";
  status: Status;
};

export type Offer = {
  id: string;
  restaurantName: string;
  pickupArea: string;
  pickupLat: number;
  pickupLng: number;
  dropArea: string;
  pickupKm: number;
  tripKm: number;
  payoutPaise: number | null;
  expiresAt: string;
};

export type Delivery = {
  id: string;
  stage: "TO_RESTAURANT" | "AT_RESTAURANT" | "TO_CUSTOMER";
  orderCode: string;
  restaurantName: string;
  restaurantAddress: string;
  restaurantLat: number;
  restaurantLng: number;
  restaurantPhoneMasked?: string;
  customerName?: string;
  customerAddress?: string;
  customerLat?: number;
  customerLng?: number;
  customerPhoneMasked?: string;
  instructions?: string;
  codPaise?: number | null;
  exception?: string | null;
};

export type Earnings = {
  todayPaise: number;
  weekPaise: number;
  deliveriesToday: number;
  pendingPaise: number;
  payablePaise: number;
};

export type EarningEntry = {
  id: string;
  createdAt: string;
  orderCode: string;
  distanceKm: number;
  minutes: number;
  feePaise: number;
  incentivePaise: number;
  tipPaise: number;
  deductionPaise: number;
  totalPaise: number;
  status: "PAYABLE" | "PENDING" | "PAID";
};

export type Incentive = {
  id: string;
  title: string;
  description: string;
  progress: number;
  target: number;
  bonusPaise: number;
  expiresAt?: string;
};

export type CashReconciliation = {
  id: string;
  createdAt: string;
  orderCode: string;
  duePaise: number;
  collectedPaise: number;
  status: "BALANCED" | "SHORT" | "EXCESS" | "DEPOSITED";
  reference?: string;
};

export type RiderProfile = {
  fullName: string;
  email: string;
  city: string;
  vehicleType: string;
  vehicleNumber: string;
  emergencyContact: string;
};

export type RiderDocument = {
  id: string;
  type: string;
  status: "PENDING" | "VERIFIED" | "REJECTED" | "EXPIRED";
  rejectionReason?: string;
  expiresAt?: string;
};

export type BankAccount = {
  id: string;
  accountHolder: string;
  accountNumberMasked: string;
  ifsc: string;
  upiId: string;
  verificationStatus: "PENDING" | "VERIFIED" | "REJECTED";
};

export type SupportMessage = {
  id: string;
  from: "RIDER" | "SUPPORT";
  body: string;
  createdAt: string;
};

export type SupportTicket = {
  id: string;
  subject: string;
  category: string;
  body: string;
  status: "OPEN" | "PENDING" | "RESOLVED" | "CLOSED";
  createdAt: string;
  linkedDeliveryId?: string;
  messages?: SupportMessage[];
};

export type SosEvent = {
  id: string;
  at: string;
  lat?: number;
  lng?: number;
  status: string;
  callbackEtaMinutes?: number;
};

export const rupees = (p: number) =>
  `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
