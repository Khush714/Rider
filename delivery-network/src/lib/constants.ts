// Shared constants (safe to import from client and server).

export const ONBOARDING_STATUSES = [
  "REGISTRATION_INCOMPLETE",
  "PENDING_VERIFICATION",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
  "DEACTIVATED",
] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

export const AVAILABILITY_STATUSES = [
  "OFFLINE",
  "AVAILABLE",
  "ASSIGNED",
  "ARRIVING_AT_RESTAURANT",
  "AT_RESTAURANT",
  "PICKUP_CONFIRMED",
  "DELIVERING",
  "TEMPORARILY_UNAVAILABLE",
] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

export const ACTIVE_AVAILABILITY: AvailabilityStatus[] = [
  "ASSIGNED",
  "ARRIVING_AT_RESTAURANT",
  "AT_RESTAURANT",
  "PICKUP_CONFIRMED",
  "DELIVERING",
];

export const TASK_STATUSES = [
  "AWAITING_MERCHANT",
  "SEARCHING",
  "OFFERED",
  "ASSIGNED",
  "EN_ROUTE_PICKUP",
  "AT_RESTAURANT",
  "PICKED_UP",
  "DELIVERING",
  "DELIVERED",
  "FAILED",
  "CANCELLED",
  "UNASSIGNABLE",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TERMINAL_TASK_STATUSES: TaskStatus[] = ["DELIVERED", "FAILED", "CANCELLED"];
export const RIDER_OWNED_TASK_STATUSES: TaskStatus[] = [
  "ASSIGNED",
  "EN_ROUTE_PICKUP",
  "AT_RESTAURANT",
  "PICKED_UP",
  "DELIVERING",
];

export const VEHICLE_TYPES = ["BICYCLE", "SCOOTER", "BIKE", "EV_SCOOTER"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const DOCUMENT_KINDS = [
  "PROFILE_PHOTO",
  "AADHAAR",
  "PAN",
  "DRIVING_LICENSE",
  "VEHICLE_RC",
  "BANK_PROOF",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const REQUIRED_DOCUMENTS: DocumentKind[] = ["PROFILE_PHOTO", "AADHAAR", "PAN", "BANK_PROOF"];
export const VEHICLE_DOCUMENTS: DocumentKind[] = ["DRIVING_LICENSE", "VEHICLE_RC"];

export const TERMS_VERSION = "2026-01";
export const RIDER_TRAINING_VERSION = "2026-12-v1";

export const LEDGER_KINDS = [
  "DELIVERY_BASE",
  "DELIVERY_DISTANCE",
  "INCENTIVE_PEAK",
  "INCENTIVE_CAMPAIGN",
  "BONUS",
  "TIP",
  "CANCELLATION_COMP",
  "ADJUSTMENT",
  "PAYOUT",
  "REVERSAL",
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const ADMIN_ROLES = ["SUPER_ADMIN", "OPS", "FINANCE", "SUPPORT"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const EXCEPTION_REASONS = {
  RESTAURANT_NOT_READY: { label: "Restaurant not ready", stage: "pickup", severity: "MEDIUM" },
  RESTAURANT_CLOSED: { label: "Restaurant closed", stage: "pickup", severity: "HIGH" },
  RESTAURANT_CANNOT_FULFIL: { label: "Restaurant cannot fulfil order", stage: "pickup", severity: "HIGH" },
  RIDER_VEHICLE_ISSUE: { label: "Vehicle issue", stage: "any", severity: "MEDIUM" },
  GPS_FAILURE: { label: "GPS / app connectivity issue", stage: "any", severity: "LOW" },
  CUSTOMER_UNREACHABLE: { label: "Customer unreachable", stage: "drop", severity: "MEDIUM" },
  ADDRESS_INCORRECT: { label: "Customer address incorrect", stage: "drop", severity: "MEDIUM" },
  DELIVERY_OTP_UNAVAILABLE: { label: "Customer cannot provide OTP", stage: "drop", severity: "MEDIUM" },
  EMERGENCY: { label: "Emergency / safety incident", stage: "any", severity: "CRITICAL" },
  OTHER: { label: "Other issue", stage: "any", severity: "LOW" },
} as const;
export type ExceptionReason = keyof typeof EXCEPTION_REASONS;

export const SUPPORT_CATEGORIES = [
  "DELIVERY_ISSUE",
  "PAYMENT_ISSUE",
  "ACCOUNT_ISSUE",
  "GPS_ISSUE",
  "SAFETY_ISSUE",
  "EMERGENCY",
] as const;

/** Customer-facing status mapping (authoritative mapping delivery -> marketplace tracking). */
export const CUSTOMER_STATUS_MAP: Record<TaskStatus, string> = {
  AWAITING_MERCHANT: "AWAITING_RESTAURANT_REQUEST",
  SEARCHING: "FINDING_RIDER",
  OFFERED: "FINDING_RIDER",
  UNASSIGNABLE: "FINDING_RIDER",
  ASSIGNED: "RIDER_ASSIGNED",
  EN_ROUTE_PICKUP: "RIDER_ARRIVING_AT_RESTAURANT",
  AT_RESTAURANT: "RIDER_AT_RESTAURANT",
  PICKED_UP: "PICKED_UP",
  DELIVERING: "ON_THE_WAY",
  DELIVERED: "DELIVERED",
  FAILED: "DELIVERY_FAILED",
  CANCELLED: "DELIVERY_CANCELLED",
};

export function formatPaise(p: number): string {
  const sign = p < 0 ? "-" : "";
  const abs = Math.abs(p);
  return `${sign}₹${(abs / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
