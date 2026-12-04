import type { AvailabilityStatus, TaskStatus } from "./constants";

export type TaskAction =
  | "accept"
  | "start_pickup_route"
  | "arrive_restaurant"
  | "confirm_pickup"
  | "start_delivery"
  | "complete";

type Transition = { from: TaskStatus[]; to: TaskStatus; rider: AvailabilityStatus };

/** Delivery task lifecycle. A rider action is only valid from the listed source statuses. */
export const TASK_TRANSITIONS: Record<TaskAction, Transition> = {
  accept: { from: ["OFFERED"], to: "ASSIGNED", rider: "ASSIGNED" },
  start_pickup_route: { from: ["ASSIGNED"], to: "EN_ROUTE_PICKUP", rider: "ARRIVING_AT_RESTAURANT" },
  arrive_restaurant: { from: ["ASSIGNED", "EN_ROUTE_PICKUP"], to: "AT_RESTAURANT", rider: "AT_RESTAURANT" },
  confirm_pickup: { from: ["AT_RESTAURANT"], to: "PICKED_UP", rider: "PICKUP_CONFIRMED" },
  start_delivery: { from: ["PICKED_UP"], to: "DELIVERING", rider: "DELIVERING" },
  complete: { from: ["DELIVERING"], to: "DELIVERED", rider: "AVAILABLE" },
};

export function canTransition(action: TaskAction, current: TaskStatus): boolean {
  return TASK_TRANSITIONS[action].from.includes(current);
}

/** Statuses a rider may set themselves. Active-delivery statuses are only reachable through task actions. */
const MANUAL: Record<string, AvailabilityStatus[]> = {
  OFFLINE: ["AVAILABLE"],
  AVAILABLE: ["OFFLINE", "TEMPORARILY_UNAVAILABLE"],
  TEMPORARILY_UNAVAILABLE: ["AVAILABLE", "OFFLINE"],
};

export function canManualAvailability(from: AvailabilityStatus, to: AvailabilityStatus): boolean {
  return (MANUAL[from] ?? []).includes(to);
}

/** Cancellation by a rider is only allowed before pickup is confirmed. */
export function riderCanCancel(status: TaskStatus): boolean {
  return ["ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT"].includes(status);
}

/** Marketplace may cancel before pickup; afterwards the delivery must be completed or failed. */
export function marketplaceCanCancel(status: TaskStatus): boolean {
  return [
    "AWAITING_MERCHANT",
    "SEARCHING",
    "OFFERED",
    "UNASSIGNABLE",
    "ASSIGNED",
    "EN_ROUTE_PICKUP",
    "AT_RESTAURANT",
  ].includes(status);
}
