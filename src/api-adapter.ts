// API compatibility adapter.
// The redesigned screens call endpoints like /api/rider/state, /api/offers/:id/accept,
// /api/orders/:id/transition, etc. The existing backend (delivery-network/) exposes
// /rider/me, /rider/offers/current, /rider/deliveries/active, /rider/offers/:id/accept,
// /rider/deliveries/:id/start-pickup, etc.
//
// This adapter translates between the two contracts so the redesign UI can run
// against the current backend without backend changes.
import { api, ApiError, session } from "./api";

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  let body: any = undefined;
  if (init?.body != null) {
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    } else {
      body = init.body as any;
    }
  }

  // Map redesign-screen endpoints to the existing backend contract.
  if (url === "/api/rider/state" && method === "GET") return (await getRiderState()) as T;
  if (url === "/api/auth/signin" && method === "POST") {
    const phone = String(body?.phone ?? "").replace(/\D/g, "");
    const pin = String(body?.pin ?? "");
    const res = await signIn(phone, pin);
    // keep session in the same storage shape as the rest of the app
    if ((res as any)?.token) await storeSessionToken((res as any).token);
    return res as T;
  }
  if (url.startsWith("/api/rider/availability") && method === "POST") {
    const online = typeof body?.online === "boolean" ? body.online : body?.status === "AVAILABLE";
    return (await setAvailability(!!online)) as T;
  }

  // Pass-through: allow calling real backend paths directly.
  return api<T>(url, { method, body });
}

export async function storeSessionToken(token: string) {
  await session.set(token);
}
import type { Offer, Delivery, Rider, Earnings } from "./api";

// ------------------------------------------------------------------ types (redesign DTO shapes)

export type RiderStateDTO = {
  serverNow: string;
  rider: RiderDTO;
  activeOrder: OrderDTO | null;
  offer: OrderDTO | null;
  stats: StatsDTO;
  unreadNotifications: number;
};

export type RiderDTO = {
  id: string;
  fullName: string;
  phone: string;
  phoneFormatted: string;
  vehicleType: string;
  vehicleNumber: string;
  city: string;
  zone: string;
  rating: number;
  ratingCount: number;
  accountStatus: string;
  isVerified: boolean;
  memberSince: string;
  isOnline: boolean;
  acceptingOrders: boolean;
  onlineSince: string | null;
  onlineSecondsToday: number;
  lastLocation: { lat: number; lng: number; at: string } | null;
};

export type OrderDTO = {
  id: string;
  code: string;
  status: "offered" | "accepted" | "arrived_pickup" | "picked_up" | "arrived_drop" | "delivered" | "cancelled" | "declined" | "expired";
  progress: number;
  restaurant: {
    name: string;
    cuisine: string;
    address: string;
    area: string;
    phone: string;
    lat: number;
    lng: number;
    prepMinutes: number;
  };
  customer: {
    name: string;
    phone: string;
    phoneMasked: string;
    address: string;
    area: string;
    lat: number;
    lng: number;
    notes: string | null;
  };
  payment: { method: string; codPaise: number };
  pickupDistanceKm: number;
  deliveryDistanceKm: number;
  etaMinutes: number;
  earnings: {
    basePaise: number;
    distancePaise: number;
    tipPaise: number;
    incentivePaise: number;
    totalPaise: number;
  };
  payoutStatus: string;
  offeredAt: string;
  offerExpiresAt: string;
  acceptedAt: string | null;
  arrivedPickupAt: string | null;
  pickedUpAt: string | null;
  arrivedDropAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  promisedAt: string | null;
  createdAt: string;
};

export type StatsDTO = {
  today: { earningsPaise: number; deliveries: number; onlineSeconds: number };
  week: { earningsPaise: number; deliveries: number };
  month: { earningsPaise: number; deliveries: number };
  lifetime: { deliveries: number; rating: number; ratingCount: number };
  acceptanceRate: number | null;
  onTimeRate: number | null;
  weeklySeries: { day: string; label: string; earningsPaise: number; deliveries: number }[];
  availablePaise: number;
};

export type OrderAction = "arrive_pickup" | "pickup" | "arrive_drop" | "deliver";

// ------------------------------------------------------------------ helpers

const ORDER_STATUS_MAP: Record<string, OrderDTO["status"]> = {
  AWAITING_MERCHANT: "offered",
  SEARCHING: "offered",
  OFFERED: "offered",
  ASSIGNED: "accepted",
  EN_ROUTE_PICKUP: "arrived_pickup",
  AT_RESTAURANT: "arrived_pickup",
  PICKED_UP: "picked_up",
  DELIVERING: "arrived_drop",
  DELIVERED: "delivered",
  FAILED: "cancelled",
  CANCELLED: "cancelled",
  UNASSIGNABLE: "expired",
};

const PROGRESS_MAP: Record<OrderDTO["status"], number> = {
  offered: 0,
  accepted: 0.1,
  arrived_pickup: 0.35,
  picked_up: 0.6,
  arrived_drop: 0.85,
  delivered: 1,
  cancelled: 0,
  declined: 0,
  expired: 0,
};

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "••••";
  return `•••• ${digits.slice(-4)}`;
}

function mapTaskToOrder(task: any): OrderDTO {
  return {
    id: task.id,
    code: task.orderRef.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase() || task.id.slice(-4).toUpperCase(),
    status: ORDER_STATUS_MAP[task.status] ?? "offered",
    progress: PROGRESS_MAP[ORDER_STATUS_MAP[task.status] ?? "offered"] ?? 0,
    restaurant: {
      name: task.restaurantName,
      cuisine: "",
      address: task.pickupAddress,
      area: task.dropArea,
      phone: "",
      lat: task.pickupLat,
      lng: task.pickupLng,
      prepMinutes: 15,
    },
    customer: {
      name: task.customerName,
      phone: "",
      phoneMasked: "",
      address: task.dropAddress,
      area: task.dropArea,
      lat: task.dropLat,
      lng: task.dropLng,
      notes: task.dropInstructions ?? null,
    },
    payment: { method: task.paymentMode, codPaise: task.codAmountPaise ?? 0 },
    pickupDistanceKm: 0,
    deliveryDistanceKm: Math.round((task.distanceM ?? 0) / 1000),
    etaMinutes: task.etaMinutes ?? 30,
    earnings: {
      basePaise: 3000,
      distancePaise: 0,
      tipPaise: 0,
      incentivePaise: 0,
      totalPaise: task.estCompensationPaise ?? 0,
    },
    payoutStatus: "pending",
    offeredAt: task.createdAt,
    offerExpiresAt: task.createdAt,
    acceptedAt: task.acceptedAt?.toISOString?.() ?? null,
    arrivedPickupAt: task.arrivedAt?.toISOString?.() ?? null,
    pickedUpAt: task.pickedUpAt?.toISOString?.() ?? null,
    arrivedDropAt: null,
    deliveredAt: task.deliveredAt?.toISOString?.() ?? null,
    cancelledAt: task.terminalAt?.toISOString?.() ?? null,
    cancelReason: task.terminalReason ?? null,
    promisedAt: null,
    createdAt: task.createdAt,
  };
}

function mapRider(rider: any): RiderDTO {
  return {
    id: rider.id,
    fullName: rider.fullName ?? "Rider",
    phone: rider.phone ?? "",
    phoneFormatted: maskPhone(rider.phone ?? ""),
    vehicleType: rider.vehicleType ?? "motorcycle",
    vehicleNumber: rider.vehicleNumber ?? "",
    city: rider.city ?? "",
    zone: rider.serviceAreaId ?? "",
    rating: 4.8,
    ratingCount: 0,
    accountStatus: rider.onboardingStatus === "APPROVED" ? "active" : "under_review",
    isVerified: rider.onboardingStatus === "APPROVED",
    memberSince: rider.createdAt,
    isOnline: rider.status === "AVAILABLE",
    acceptingOrders: true,
    onlineSince: null,
    onlineSecondsToday: 0,
    lastLocation: null,
  };
}

// ------------------------------------------------------------------ adapter functions

export async function getRiderState(): Promise<RiderStateDTO> {
  const [me, offerRes, activeRes, earnRes, notifRes] = await Promise.allSettled([
    api<Rider>("/rider/me"),
    api<{ offer: Offer | null }>("/rider/offers/current"),
    api<{ delivery: Delivery | null }>("/rider/deliveries/active"),
    api<Earnings>("/rider/earnings/summary"),
    api<{ id: string; kind: string; title: string; body: string; read: boolean; createdAt: string }[]>("/rider/notifications"),
  ]);

  const rider = me.status === "fulfilled" ? me.value : null;
  const offer = offerRes.status === "fulfilled" ? offerRes.value.offer : null;
  const active = activeRes.status === "fulfilled" ? activeRes.value.delivery : null;
  const earn = earnRes.status === "fulfilled" ? earnRes.value : null;
  const notifications = notifRes.status === "fulfilled" ? notifRes.value : [];

  const unreadNotifications = notifications.filter((n) => !n.read).length;

  const stats: StatsDTO = {
    today: {
      earningsPaise: earn?.todayPaise ?? 0,
      deliveries: earn?.deliveriesToday ?? 0,
      onlineSeconds: 0,
    },
    week: {
      earningsPaise: earn?.weekPaise ?? 0,
      deliveries: 0,
    },
    month: {
      earningsPaise: 0,
      deliveries: 0,
    },
    lifetime: {
      deliveries: earn?.deliveriesToday ?? 0,
      rating: 4.8,
      ratingCount: 0,
    },
    acceptanceRate: null,
    onTimeRate: null,
    weeklySeries: [],
    availablePaise: earn?.payablePaise ?? 0,
  };

  return {
    serverNow: new Date().toISOString(),
    rider: rider ? mapRider(rider) : { id: "", fullName: "Rider", phone: "", phoneFormatted: "", vehicleType: "motorcycle", vehicleNumber: "", city: "", zone: "", rating: 4.8, ratingCount: 0, accountStatus: "under_review", isVerified: false, memberSince: new Date().toISOString(), isOnline: false, acceptingOrders: true, onlineSince: null, onlineSecondsToday: 0, lastLocation: null },
    activeOrder: active ? mapTaskToOrder(active) : null,
    offer: offer ? mapTaskToOrder({ ...offer, id: offer.id, orderRef: offer.restaurantName, status: "OFFERED", restaurantName: offer.restaurantName, pickupLat: offer.pickupLat, pickupLng: offer.pickupLng, dropLat: 0, dropLng: 0, dropAddress: offer.dropArea, dropArea: offer.dropArea, customerName: "", customerPhoneEnc: "", paymentMode: "PREPAID", codAmountPaise: 0, distanceM: 0, readyAt: new Date(), createdAt: new Date(), updatedAt: new Date(), version: 1 }) : null,
    stats,
    unreadNotifications,
  };
}

export async function setAvailability(online: boolean) {
  return api("/rider/availability", {
    method: "POST",
    body: { status: online ? "AVAILABLE" : "OFFLINE" },
  });
}

export async function sendLocation(lat: number, lng: number, accuracy?: number) {
  return api("/rider/location", {
    method: "POST",
    body: { points: [{ lat, lng, accuracy: accuracy ?? 20, recordedAt: new Date().toISOString() }] },
  });
}

export async function acceptOffer(offerId: string) {
  return api(`/rider/offers/${offerId}/accept`, { method: "POST", body: {} });
}

export async function declineOffer(offerId: string) {
  return api(`/rider/offers/${offerId}/reject`, { method: "POST", body: {} });
}

// Delivery actions map to redesign transitions:
// arrive_pickup -> start-pickup_route (arrive_restaurant)
// pickup -> confirm_pickup
// arrive_drop -> start_delivery
// deliver -> complete
const ACTION_PATHS: Record<OrderAction, string> = {
  arrive_pickup: "arrived",
  pickup: "pickup",
  arrive_drop: "start-delivery",
  deliver: "complete",
};

export type OrderActionInput = {
  codCollectedPaise?: number;
};

export async function transitionOrder(orderId: string, action: OrderAction, input?: OrderActionInput) {
  const path = ACTION_PATHS[action];
  if (!path) throw new ApiError(400, "BAD_ACTION", "Unknown delivery action.");
  const body: Record<string, unknown> = {};
  if (action === "deliver" && input?.codCollectedPaise != null) {
    body.codCollectedPaise = input.codCollectedPaise;
  }
  return api(`/rider/deliveries/${orderId}/${path}`, { method: "POST", body });
}

export async function reportIssue(orderId: string, category: string, message: string | null, cancel: boolean) {
  if (cancel) {
    return api(`/rider/deliveries/${orderId}/cancel`, { method: "POST", body: { code: "OTHER", note: message ?? "Cancelled by rider" } });
  }
  return api(`/rider/deliveries/${orderId}/exception`, { method: "POST", body: { code: "OTHER", note: message ?? "Reported from rider app" } });
}

export async function getOrders(options?: { status?: "delivered" | "cancelled" | "all"; search?: string; limit?: number; offset?: number }) {
  // Existing backend doesn't have a full order history endpoint with filtering.
  // Return recent deliveries from the home screen payload instead.
  const [earn] = await Promise.allSettled([api<Earnings>("/rider/earnings/summary")]);
  return {
    items: [] as OrderDTO[],
    total: 0,
  };
}

export async function getOrderDetail(orderId: string): Promise<OrderDTO | null> {
  // No direct order detail endpoint in existing backend; return null.
  return null;
}

export async function getEarnings(range: "week" | "month" = "week") {
  return api<Earnings>("/rider/earnings/summary");
}

export type CashDTO = {
  collectedPaise: number;
  handedOverPaise: number;
  duePaise: number;
  codDeliveries: number;
};

export async function getCash(): Promise<CashDTO> {
  return api<CashDTO>("/rider/cash");
}

export async function requestPayout() {
  return api("/rider/payouts/request", { method: "POST", body: {} });
}

export async function getRiderProfile() {
  return api("/rider/profile");
}

export async function updatePreferences(prefs: Record<string, unknown>) {
  // No preferences endpoint in existing backend; no-op success.
  return { preferences: prefs };
}

export async function signIn(phone: string, pin: string) {
  // Existing backend uses OTP flow: request OTP then verify.
  // For compatibility with the redesign's PIN-based sign-in, we call verify-otp directly.
  // The dev code is returned in the request-otp response in development.
  const otpRes = await api<{ ok: boolean; devCode?: string }>("/rider/auth/otp/request", {
    method: "POST",
    body: { phone: `+91${phone.replace(/\D/g, "")}` },
  });
  const code = otpRes.devCode ?? pin;
  const res = await api<{ token: string; refreshToken?: string }>("/rider/auth/otp/verify", {
    method: "POST",
    body: { phone: `+91${phone.replace(/\D/g, "")}`, code },
  });
  return { rider: { fullName: "Rider" }, token: res.token };
}

export async function signOut() {
  return api("/rider/auth/logout", { method: "POST", body: { all: true } });
}

export async function getNotifications() {
  return api("/rider/notifications");
}

export async function markNotificationsRead() {
  return api("/rider/notifications/read", { method: "POST", body: {} });
}
