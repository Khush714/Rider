/**
 * Shared order domain contract. Safe to import from both server and client —
 * it contains no database or Node-only dependencies.
 */

export const ORDER_STATUSES = [
  "offered",
  "accepted",
  "arrived_pickup",
  "picked_up",
  "arrived_drop",
  "delivered",
  "cancelled",
  "declined",
  "expired",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Statuses that mean the rider is actively working a delivery. */
export const ACTIVE_STATUSES: OrderStatus[] = [
  "accepted",
  "arrived_pickup",
  "picked_up",
  "arrived_drop",
];

export const CLOSED_STATUSES: OrderStatus[] = ["delivered", "cancelled", "declined", "expired"];

/**
 * Delivery progress contract.
 *
 * The three agreed milestones are preserved exactly:
 *   accepted -> 0.1 · picked_up -> 0.6 · delivered -> 1
 * The intermediate at-location states interpolate between them so the progress
 * rail keeps moving while the lifecycle stays backend-authoritative.
 */
export const PROGRESS: Record<OrderStatus, number> = {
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

export const MILESTONE_PROGRESS = {
  accepted: 0.1,
  picked_up: 0.6,
  delivered: 1,
} as const;

export type OrderAction = "arrive_pickup" | "pickup" | "arrive_drop" | "deliver";

/** Valid forward transitions. Backend is the single source of truth. */
export const TRANSITIONS: Record<OrderAction, { from: OrderStatus; to: OrderStatus }> = {
  arrive_pickup: { from: "accepted", to: "arrived_pickup" },
  pickup: { from: "arrived_pickup", to: "picked_up" },
  arrive_drop: { from: "picked_up", to: "arrived_drop" },
  deliver: { from: "arrived_drop", to: "delivered" },
};

export type TimelineStepKey =
  | "assigned"
  | "to_pickup"
  | "at_pickup"
  | "picked_up"
  | "to_drop"
  | "at_drop"
  | "delivered";

export const TIMELINE_STEPS: { key: TimelineStepKey; label: string; short: string }[] = [
  { key: "assigned", label: "Order assigned", short: "Assigned" },
  { key: "to_pickup", label: "Navigate to restaurant", short: "To restaurant" },
  { key: "at_pickup", label: "Arrived at restaurant", short: "At restaurant" },
  { key: "picked_up", label: "Order picked up", short: "Picked up" },
  { key: "to_drop", label: "Navigate to customer", short: "To customer" },
  { key: "at_drop", label: "Arrived at customer", short: "At customer" },
  { key: "delivered", label: "Delivery completed", short: "Delivered" },
];

export type OrderDTO = {
  id: number;
  code: string;
  status: OrderStatus;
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
  events?: OrderEventDTO[];
};

export type OrderEventDTO = {
  id: number;
  type: string;
  label: string;
  detail: string | null;
  at: string;
};

export type StepState = {
  key: TimelineStepKey;
  label: string;
  short: string;
  state: "done" | "active" | "upcoming";
  at: string | null;
};

/** Derives the seven-step delivery rail from the authoritative order record. */
export function buildTimeline(order: OrderDTO): StepState[] {
  const ts: Record<TimelineStepKey, string | null> = {
    assigned: order.acceptedAt,
    to_pickup: order.acceptedAt,
    at_pickup: order.arrivedPickupAt,
    picked_up: order.pickedUpAt,
    to_drop: order.pickedUpAt,
    at_drop: order.arrivedDropAt,
    delivered: order.deliveredAt,
  };

  const activeKey: TimelineStepKey | null =
    order.status === "accepted"
      ? "to_pickup"
      : order.status === "arrived_pickup"
        ? "at_pickup"
        : order.status === "picked_up"
          ? "to_drop"
          : order.status === "arrived_drop"
            ? "at_drop"
            : order.status === "delivered"
              ? "delivered"
              : null;

  if (order.status === "delivered") {
    return TIMELINE_STEPS.map((step) => ({
      key: step.key,
      label: step.label,
      short: step.short,
      state: "done" as const,
      at: ts[step.key],
    }));
  }

  if (!activeKey) {
    return TIMELINE_STEPS.map((step) => ({
      key: step.key,
      label: step.label,
      short: step.short,
      state: "upcoming" as const,
      at: null,
    }));
  }

  const activeIndex = TIMELINE_STEPS.findIndex((s) => s.key === activeKey);
  return TIMELINE_STEPS.map((step, index) => {
    if (index < activeIndex) {
      return { ...step, state: "done" as const, at: ts[step.key] };
    }
    if (index === activeIndex) {
      return { ...step, state: "active" as const, at: ts[step.key] };
    }
    return { ...step, state: "upcoming" as const, at: null };
  });
}

export type StageView = {
  /** Short status line, e.g. "Heading to pickup". */
  headline: string;
  /** Supporting instruction. */
  detail: string;
  /** Which endpoint the rider is travelling to next, if any. */
  target: "pickup" | "drop" | null;
  /** The single primary action for this stage. */
  primary: { action: OrderAction; label: string; busyLabel: string } | null;
  /** True when the rider is en route and live navigation is relevant. */
  navigating: boolean;
};

export function getStageView(order: OrderDTO): StageView {
  switch (order.status) {
    case "accepted":
      return {
        headline: "Head to the restaurant",
        detail: `Pick up the order from ${order.restaurant.name}, ${order.restaurant.area}.`,
        target: "pickup",
        primary: { action: "arrive_pickup", label: "Arrived at restaurant", busyLabel: "Confirming…" },
        navigating: true,
      };
    case "arrived_pickup":
      return {
        headline: "Collect the order",
        detail: `Confirm the order code ${order.code} with the kitchen before leaving.`,
        target: "pickup",
        primary: { action: "pickup", label: "Confirm pickup", busyLabel: "Confirming…" },
        navigating: false,
      };
    case "picked_up":
      return {
        headline: "Deliver to customer",
        detail: `Drop at ${order.customer.area}. ${order.customer.notes ? order.customer.notes : "Follow the customer's delivery instructions."}`,
        target: "drop",
        primary: { action: "arrive_drop", label: "Arrived at customer", busyLabel: "Confirming…" },
        navigating: true,
      };
    case "arrived_drop":
      return {
        headline: "Hand over the order",
        detail:
          order.payment.method === "cod"
            ? `Collect ${formatRupees(order.payment.codPaise)} before handing over.`
            : "Hand the order to the customer and confirm the delivery.",
        target: "drop",
        primary: { action: "deliver", label: "Complete delivery", busyLabel: "Completing…" },
        navigating: false,
      };
    case "delivered":
      return {
        headline: "Delivery completed",
        detail: "Earnings have been added to your balance.",
        target: null,
        primary: null,
        navigating: false,
      };
    default:
      return {
        headline: "Delivery closed",
        detail: order.cancelReason ?? "This delivery is no longer active.",
        target: null,
        primary: null,
        navigating: false,
      };
  }
}

function formatRupees(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}

export function statusLabel(status: OrderStatus): string {
  switch (status) {
    case "offered":
      return "New request";
    case "accepted":
      return "Heading to pickup";
    case "arrived_pickup":
      return "At restaurant";
    case "picked_up":
      return "On the way";
    case "arrived_drop":
      return "At customer";
    case "delivered":
      return "Delivered";
    case "cancelled":
      return "Cancelled";
    case "declined":
      return "Declined";
    case "expired":
      return "Expired";
  }
}
