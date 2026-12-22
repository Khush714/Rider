import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").defaultNow().notNull();
const updatedAt = () => ts("updated_at").defaultNow().notNull();
const pk = () => uuid("id").primaryKey().defaultRandom();
const big = (name: string) => bigint(name, { mode: "number" });

/* ───────────── Admin / operations identity ───────────── */
export const adminUsers = pgTable("admin_users", {
  id: pk(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: ts("locked_until"),
  createdAt: createdAt(),
});

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: pk(),
    adminId: uuid("admin_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("admin_sessions_admin_idx").on(t.adminId)],
);

/** Replay protection for signed Marketplace->Rider admin integration calls. */
export const adminIntegrationNonces = pgTable(
  "admin_integration_nonces",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    nonce: text("nonce").notNull(),
    scope: text("scope").notNull(),
    adminId: uuid("admin_id"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("admin_integration_nonces_nonce_uidx").on(t.nonce),
    index("admin_integration_nonces_expires_idx").on(t.expiresAt),
  ],
);


/* ───────────── Service areas, zones, configuration ───────────── */
export const serviceAreas = pgTable("delivery_service_areas", {
  id: pk(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull().default("ACTIVE"), // ACTIVE | PAUSED | DISABLED
  centerLat: doublePrecision("center_lat").notNull(),
  centerLng: doublePrecision("center_lng").notNull(),
  radiusM: integer("radius_m").notNull(),
  polygon: jsonb("polygon").$type<[number, number][] | null>(), // [[lat,lng],...] overrides radius when set
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const deliveryZones = pgTable(
  "delivery_zones",
  {
    id: pk(),
    serviceAreaId: uuid("service_area_id").notNull().references(() => serviceAreas.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    centerLat: doublePrecision("center_lat").notNull(),
    centerLng: doublePrecision("center_lng").notNull(),
    radiusM: integer("radius_m").notNull(),
    polygon: jsonb("polygon").$type<[number, number][] | null>(),
    createdAt: createdAt(),
  },
  (t) => [index("delivery_zones_area_idx").on(t.serviceAreaId)],
);

export const deliveryConfig = pgTable("delivery_configuration", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: updatedAt(),
});

export const compensationRules = pgTable(
  "compensation_rules",
  {
    id: pk(),
    name: text("name").notNull(),
    kind: text("kind").notNull(), // BASE | PER_KM | PEAK | CAMPAIGN | CANCELLATION
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    priority: integer("priority").notNull().default(100),
    serviceAreaId: uuid("service_area_id").references(() => serviceAreas.id),
    active: boolean("active").notNull().default(true),
    startsAt: ts("starts_at"),
    endsAt: ts("ends_at"),
    createdBy: text("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("comp_rule_kind", sql`${t.kind} in ('BASE','PER_KM','PEAK','CAMPAIGN','CANCELLATION')`)],
);

/* ───────────── Riders ───────────── */
export const riders = pgTable(
  "delivery_riders",
  {
    id: pk(),
    phone: text("phone").notNull().unique(),
    fullName: text("full_name"),
    address: text("address"),
    city: text("city"),
    emergencyName: text("emergency_name"),
    emergencyPhone: text("emergency_phone"),
    vehicleType: text("vehicle_type"),
    vehicleRegistration: text("vehicle_registration"),
    bankHolder: text("bank_holder"),
    bankAccountEnc: text("bank_account_enc"), // AES-256-GCM
    bankAccountLast4: text("bank_account_last4"),
    bankIfsc: text("bank_ifsc"),
    upiIdEnc: text("upi_id_enc"),
    onboardingStatus: text("onboarding_status").notNull().default("REGISTRATION_INCOMPLETE"),
    statusReason: text("status_reason"),
    serviceAreaId: uuid("service_area_id").references(() => serviceAreas.id),
    termsAcceptedAt: ts("terms_accepted_at"),
    termsVersion: text("terms_version"),
    trainingCompletedAt: ts("training_completed_at"),
    trainingVersion: text("training_version"),
    trainingScore: integer("training_score"),
    locationConsentAt: ts("location_consent_at"),
    submittedAt: ts("submitted_at"),
    reviewedBy: uuid("reviewed_by").references(() => adminUsers.id),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("riders_status_idx").on(t.onboardingStatus),
    check(
      "riders_onboarding_chk",
      sql`${t.onboardingStatus} in ('REGISTRATION_INCOMPLETE','PENDING_VERIFICATION','APPROVED','REJECTED','SUSPENDED','DEACTIVATED')`,
    ),
  ],
);

export const riderDocuments = pgTable(
  "rider_documents",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull().default("PENDING"), // PENDING | VERIFIED | REJECTED | SUPERSEDED
    reviewReason: text("review_reason"),
    reviewedBy: uuid("reviewed_by").references(() => adminUsers.id),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("rider_documents_rider_idx").on(t.riderId)],
);

export const riderOtps = pgTable(
  "rider_otps",
  {
    id: pk(),
    phone: text("phone").notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: ts("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    consumedAt: ts("consumed_at"),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [index("rider_otps_phone_idx").on(t.phone, t.createdAt)],
);

export const riderSessions = pgTable(
  "rider_sessions",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    deviceLabel: text("device_label"),
    lastSeenAt: ts("last_seen_at").defaultNow().notNull(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("rider_sessions_rider_idx").on(t.riderId)],
);

export const riderAvailability = pgTable(
  "rider_availability",
  {
    riderId: uuid("rider_id").primaryKey().references(() => riders.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("OFFLINE"),
    activeTaskId: uuid("active_task_id"),
    goOfflineAfterTask: boolean("go_offline_after_task").notNull().default(false),
    onlineSince: ts("online_since"),
    lastSeenAt: ts("last_seen_at"),
    statusChangedAt: ts("status_changed_at").defaultNow().notNull(),
    lastAssignmentEndedAt: ts("last_assignment_ended_at"),
  },
  (t) => [
    index("rider_availability_status_idx").on(t.status),
    check(
      "rider_availability_chk",
      sql`${t.status} in ('OFFLINE','AVAILABLE','ASSIGNED','ARRIVING_AT_RESTAURANT','AT_RESTAURANT','PICKUP_CONFIRMED','DELIVERING','TEMPORARILY_UNAVAILABLE')`,
    ),
  ],
);

export const riderAvailabilityHistory = pgTable(
  "rider_availability_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    reason: text("reason"),
    taskId: uuid("task_id"),
    createdAt: createdAt(),
  },
  (t) => [index("rider_avail_hist_idx").on(t.riderId, t.createdAt)],
);

export const riderLocations = pgTable(
  "rider_locations",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    taskId: uuid("task_id"),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    accuracyM: doublePrecision("accuracy_m"),
    speedMps: doublePrecision("speed_mps"),
    heading: doublePrecision("heading"),
    batteryPct: integer("battery_pct"),
    recordedAt: ts("recorded_at").notNull(),
    receivedAt: ts("received_at").defaultNow().notNull(),
  },
  (t) => [
    index("rider_locations_rider_time_idx").on(t.riderId, t.recordedAt),
    index("rider_locations_task_idx").on(t.taskId),
    index("rider_locations_received_idx").on(t.receivedAt),
  ],
);

export const riderCurrentLocation = pgTable("rider_current_location", {
  riderId: uuid("rider_id").primaryKey().references(() => riders.id, { onDelete: "cascade" }),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  accuracyM: doublePrecision("accuracy_m"),
  heading: doublePrecision("heading"),
  recordedAt: ts("recorded_at").notNull(),
  receivedAt: ts("received_at").defaultNow().notNull(),
});

/* ───────────── Delivery tasks (reference Marketplace orders; never duplicate them) ───────────── */
export const deliveryTasks = pgTable(
  "delivery_tasks",
  {
    id: pk(),
    marketplaceOrderId: text("marketplace_order_id").notNull().unique(),
    orderRef: text("order_ref").notNull(),
    restaurantId: text("restaurant_id").notNull(),
    restaurantName: text("restaurant_name").notNull(),
    pickupLat: doublePrecision("pickup_lat").notNull(),
    pickupLng: doublePrecision("pickup_lng").notNull(),
    pickupAddress: text("pickup_address").notNull(),
    pickupNotes: text("pickup_notes"),
    dropLat: doublePrecision("drop_lat").notNull(),
    dropLng: doublePrecision("drop_lng").notNull(),
    dropAddress: text("drop_address").notNull(),
    dropArea: text("drop_area").notNull(),
    dropInstructions: text("drop_instructions"),
    customerName: text("customer_name").notNull(),
    customerPhoneEnc: text("customer_phone_enc").notNull(),
    status: text("status").notNull(),
    serviceAreaId: uuid("service_area_id").notNull().references(() => serviceAreas.id),
    zoneId: uuid("zone_id").references(() => deliveryZones.id),
    readyAt: ts("ready_at"),
    readyConfirmedAt: ts("ready_confirmed_at"),
    handoverConfirmedAt: ts("handover_confirmed_at"),
    paymentMode: text("payment_mode").notNull().default("PREPAID"),
    codAmountPaise: integer("cod_amount_paise").notNull().default(0),
    codCollectedPaise: integer("cod_collected_paise"),
    customerFeePaise: integer("customer_fee_paise").notNull().default(0),
    tipPaise: integer("tip_paise").notNull().default(0),
    itemCount: integer("item_count").notNull().default(1),
    distanceM: integer("distance_m").notNull(),
    priority: integer("priority").notNull().default(0),
    riderId: uuid("rider_id").references(() => riders.id),
    currentAssignmentId: uuid("current_assignment_id"),
    dispatchRounds: integer("dispatch_rounds").notNull().default(0),
    offerCount: integer("offer_count").notNull().default(0),
    nextDispatchAt: ts("next_dispatch_at"),
    searchStartedAt: ts("search_started_at"),
    otpVersion: integer("otp_version").notNull().default(1),
    otpIssuedAt: ts("otp_issued_at").defaultNow().notNull(),
    otpAttempts: integer("otp_attempts").notNull().default(0),
    completionMethod: text("completion_method"), // OTP | ADMIN_EXCEPTION
    proofKey: text("proof_key"),
    acceptedAt: ts("accepted_at"),
    arrivedAt: ts("arrived_at"),
    pickedUpAt: ts("picked_up_at"),
    deliveredAt: ts("delivered_at"),
    terminalAt: ts("terminal_at"),
    terminalReason: text("terminal_reason"),
    source: text("source").notNull().default("MARKETPLACE"),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("delivery_tasks_status_dispatch_idx").on(t.status, t.nextDispatchAt),
    index("delivery_tasks_restaurant_idx").on(t.restaurantId, t.createdAt),
    index("delivery_tasks_rider_idx").on(t.riderId, t.status),
    index("delivery_tasks_created_idx").on(t.createdAt),
    check(
      "delivery_tasks_status_chk",
      sql`${t.status} in ('AWAITING_MERCHANT','SEARCHING','OFFERED','ASSIGNED','EN_ROUTE_PICKUP','AT_RESTAURANT','PICKED_UP','DELIVERING','DELIVERED','FAILED','CANCELLED','UNASSIGNABLE')`,
    ),
  ],
);

export const deliveryAssignments = pgTable(
  "delivery_assignments",
  {
    id: pk(),
    taskId: uuid("task_id").notNull().references(() => deliveryTasks.id, { onDelete: "cascade" }),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    status: text("status").notNull(), // OFFERED | ACCEPTED | REJECTED | EXPIRED | CANCELLED | REASSIGNED | COMPLETED
    source: text("source").notNull().default("DISPATCH"),
    offeredAt: ts("offered_at").defaultNow().notNull(),
    expiresAt: ts("expires_at").notNull(),
    respondedAt: ts("responded_at"),
    endedAt: ts("ended_at"),
    reason: text("reason"),
    scoreDetail: jsonb("score_detail"), // internal only – never exposed to customers/riders
    pickupDistanceM: integer("pickup_distance_m"),
    estCompensationPaise: integer("est_compensation_paise"),
    expiringNotified: boolean("expiring_notified").notNull().default(false),
    createdBy: text("created_by").notNull().default("SYSTEM"),
  },
  (t) => [
    // One offer/active assignment per rider; assignment-task links support two-task batches.
    uniqueIndex("assign_one_live_per_task").on(t.taskId).where(sql`${t.status} in ('OFFERED','ACCEPTED')`),
    uniqueIndex("assign_one_offer_per_rider").on(t.riderId).where(sql`${t.status} = 'OFFERED'`),
    uniqueIndex("assign_one_active_per_rider").on(t.riderId).where(sql`${t.status} = 'ACCEPTED'`),
    index("assign_task_idx").on(t.taskId),
    index("assign_rider_idx").on(t.riderId, t.offeredAt),
    index("assign_expiry_idx").on(t.status, t.expiresAt),
  ],
);

export const deliveryAssignmentTasks = pgTable(
  "delivery_assignment_tasks",
  {
    assignmentId: uuid("assignment_id").notNull().references(() => deliveryAssignments.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => deliveryTasks.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    active: boolean("active").notNull().default(true),
    estCompensationPaise: integer("est_compensation_paise"),
  },
  (t) => [
    uniqueIndex("delivery_assignment_tasks_pair_unique").on(t.assignmentId, t.taskId),
    uniqueIndex("delivery_assignment_tasks_active_task_unique").on(t.taskId).where(sql`${t.active}`),
    index("delivery_assignment_tasks_assignment_idx").on(t.assignmentId, t.position),
    check("delivery_assignment_tasks_position_chk", sql`${t.position} in (0,1)`),
  ],
);

export const deliveryEvents = pgTable(
  "delivery_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    taskId: uuid("task_id").notNull().references(() => deliveryTasks.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    actorType: text("actor_type").notNull(), // SYSTEM | RIDER | ADMIN | MARKETPLACE | MERCHANT
    actorId: text("actor_id"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    payload: jsonb("payload"),
    createdAt: createdAt(),
  },
  (t) => [index("delivery_events_task_idx").on(t.taskId, t.id)],
);

export const deliveryIncidents = pgTable(
  "delivery_incidents",
  {
    id: pk(),
    taskId: uuid("task_id").references(() => deliveryTasks.id, { onDelete: "set null" }),
    riderId: uuid("rider_id").references(() => riders.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    severity: text("severity").notNull().default("MEDIUM"),
    status: text("status").notNull().default("OPEN"), // OPEN | ACKNOWLEDGED | ESCALATED | RESOLVED
    reason: text("reason"),
    reportedByType: text("reported_by_type").notNull(),
    reportedById: text("reported_by_id"),
    resolution: text("resolution"),
    resolvedBy: text("resolved_by"),
    resolvedAt: ts("resolved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("incidents_status_idx").on(t.status, t.createdAt),
    uniqueIndex("incidents_open_unique")
      .on(t.taskId, t.kind)
      .where(sql`${t.status} in ('OPEN','ACKNOWLEDGED','ESCALATED') and ${t.taskId} is not null`),
  ],
);

/* ───────────── Financial ledger & payouts ───────────── */
export const riderLedger = pgTable(
  "rider_earnings_ledger",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    taskId: uuid("task_id").references(() => deliveryTasks.id),
    kind: text("kind").notNull(),
    amountPaise: big("amount_paise").notNull(), // signed; immutable (enforced by trigger)
    availableAt: ts("available_at").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    description: text("description").notNull(),
    breakdown: jsonb("breakdown"),
    refType: text("ref_type"),
    refId: text("ref_id"),
    reversesEntryId: big("reverses_entry_id"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("ledger_rider_idx").on(t.riderId, t.createdAt),
    index("ledger_task_idx").on(t.taskId),
  ],
);

export const ledgerAdjustments = pgTable(
  "ledger_adjustments",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    taskId: uuid("task_id").references(() => deliveryTasks.id),
    kind: text("kind").notNull().default("ADJUSTMENT"), // ADJUSTMENT | BONUS | REVERSAL
    amountPaise: big("amount_paise").notNull(),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED
    createdBy: uuid("created_by").notNull().references(() => adminUsers.id),
    decidedBy: uuid("decided_by").references(() => adminUsers.id),
    decidedAt: ts("decided_at"),
    ledgerEntryId: big("ledger_entry_id"),
    createdAt: createdAt(),
  },
  (t) => [index("adjustments_status_idx").on(t.status)],
);

export const payoutBatches = pgTable("rider_payout_batches", {
  id: pk(),
  status: text("status").notNull().default("DRAFT"), // DRAFT | APPROVED | COMPLETED | CANCELLED
  note: text("note"),
  totalPaise: big("total_paise").notNull().default(0),
  createdBy: uuid("created_by").notNull().references(() => adminUsers.id),
  approvedBy: uuid("approved_by").references(() => adminUsers.id),
  approvedAt: ts("approved_at"),
  createdAt: createdAt(),
});

export const riderCashHandovers = pgTable(
  "rider_cash_handovers",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    amountPaise: big("amount_paise").notNull(),
    reference: text("reference").notNull(),
    receivedBy: uuid("received_by").notNull().references(() => adminUsers.id),
    createdAt: createdAt(),
  },
  (t) => [
    check("rider_cash_handovers_amount_chk", sql`${t.amountPaise} > 0`),
    uniqueIndex("rider_cash_handovers_reference_uidx").on(t.riderId, t.reference),
    index("rider_cash_handovers_rider_idx").on(t.riderId, t.createdAt),
  ],
);

export const riderPayouts = pgTable(
  "rider_payouts",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    batchId: uuid("batch_id").references(() => payoutBatches.id),
    amountPaise: big("amount_paise").notNull(),
    status: text("status").notNull().default("REQUESTED"), // REQUESTED | APPROVED | PROCESSING | PAID | FAILED | CANCELLED
    requestedBy: text("requested_by").notNull(),
    bankSnapshot: jsonb("bank_snapshot"), // masked
    payoutRef: text("payout_ref"), // bank UTR / provider reference – required to mark PAID
    providerReference: text("provider_reference"),
    providerStatus: text("provider_status"),
    providerAttemptedAt: ts("provider_attempted_at"),
    failureReason: text("failure_reason"),
    idempotencyKey: text("idempotency_key").unique(),
    approvedBy: uuid("approved_by").references(() => adminUsers.id),
    approvedAt: ts("approved_at"),
    paidBy: uuid("paid_by").references(() => adminUsers.id),
    paidAt: ts("paid_at"),
    reconciledBy: uuid("reconciled_by").references(() => adminUsers.id),
    reconciledAt: ts("reconciled_at"),
    createdAt: createdAt(),
  },
  (t) => [index("payouts_rider_idx").on(t.riderId, t.status), index("payouts_status_idx").on(t.status)],
);

/* ───────────── Support ───────────── */
export const supportTickets = pgTable(
  "rider_support_tickets",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => deliveryTasks.id),
    category: text("category").notNull(),
    subject: text("subject").notNull(),
    idempotencyKey: text("idempotency_key"),
    requestHash: text("request_hash"),
    status: text("status").notNull().default("OPEN"), // OPEN | IN_PROGRESS | RESOLVED | CLOSED
    priority: text("priority").notNull().default("NORMAL"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tickets_rider_idx").on(t.riderId), index("tickets_status_idx").on(t.status),
    uniqueIndex("tickets_idempotency_unique").on(t.idempotencyKey),
  ],
);

export const supportMessages = pgTable(
  "rider_support_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ticketId: uuid("ticket_id").notNull().references(() => supportTickets.id, { onDelete: "cascade" }),
    authorType: text("author_type").notNull(),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    idempotencyKey: text("idempotency_key"),
    requestHash: text("request_hash"),
    createdAt: createdAt(),
  },
  (t) => [index("support_messages_ticket_idx").on(t.ticketId, t.id), uniqueIndex("support_messages_idempotency_unique").on(t.idempotencyKey)],
);

export const riderTrainingProgress = pgTable(
  "rider_training_progress",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    lessonId: text("lesson_id").notNull(),
    completedAt: ts("completed_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("rider_training_progress_unique").on(t.riderId, t.version, t.lessonId),
    index("rider_training_progress_rider_idx").on(t.riderId, t.version),
  ],
);

export const riderSosAlerts = pgTable(
  "rider_sos_alerts",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id),
    taskId: uuid("task_id").references(() => deliveryTasks.id, { onDelete: "set null" }),
    status: text("status").notNull().default("OPEN"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    accuracyM: doublePrecision("accuracy_m"),
    locationRecordedAt: ts("location_recorded_at"),
    idempotencyKey: text("idempotency_key").notNull(),
    resolution: text("resolution"),
    resolvedBy: uuid("resolved_by").references(() => adminUsers.id),
    resolvedAt: ts("resolved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("rider_sos_idempotency_unique").on(t.riderId, t.idempotencyKey),
    uniqueIndex("rider_sos_one_open_unique").on(t.riderId).where(sql`${t.status} in ('OPEN','ACKNOWLEDGED')`),
    index("rider_sos_status_idx").on(t.status, t.createdAt),
    check("rider_sos_status_chk", sql`${t.status} in ('OPEN','ACKNOWLEDGED','RESOLVED')`),
  ],
);

export const riderIncentiveCampaigns = pgTable(
  "rider_incentive_campaigns",
  {
    id: pk(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    deliveryTarget: integer("delivery_target").notNull(),
    rewardPaise: integer("reward_paise").notNull(),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    active: boolean("active").notNull().default(false),
    createdBy: uuid("created_by").references(() => adminUsers.id),
    idempotencyKey: text("idempotency_key"),
    requestHash: text("request_hash"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("rider_incentive_campaigns_active_idx").on(t.active, t.startsAt, t.endsAt),
    uniqueIndex("rider_incentive_campaigns_idempotency_unique").on(t.idempotencyKey),
    check("rider_incentive_target_chk", sql`${t.deliveryTarget} > 0`),
    check("rider_incentive_reward_chk", sql`${t.rewardPaise} > 0`),
    check("rider_incentive_window_chk", sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

export const riderReferralCodes = pgTable(
  "rider_referral_codes",
  {
    riderId: uuid("rider_id").primaryKey().references(() => riders.id, { onDelete: "cascade" }),
    code: text("code").notNull().unique(),
    createdAt: createdAt(),
  },
);

export const riderReferrals = pgTable(
  "rider_referrals",
  {
    id: pk(),
    referrerId: uuid("referrer_id").notNull().references(() => riders.id),
    referredRiderId: uuid("referred_rider_id").notNull().references(() => riders.id),
    code: text("code").notNull(),
    status: text("status").notNull().default("PENDING"),
    qualifiedAt: ts("qualified_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("rider_referrals_referred_unique").on(t.referredRiderId),
    index("rider_referrals_referrer_idx").on(t.referrerId, t.createdAt),
    check("rider_referrals_status_chk", sql`${t.status} in ('PENDING','REWARDED')`),
  ],
);

export const riderVehicleChangeRequests = pgTable(
  "rider_vehicle_change_requests",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    vehicleType: text("vehicle_type").notNull(),
    vehicleRegistration: text("vehicle_registration"),
    status: text("status").notNull().default("PENDING"),
    reason: text("reason"),
    reviewedBy: uuid("reviewed_by").references(() => adminUsers.id),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("rider_vehicle_change_rider_idx").on(t.riderId, t.createdAt),
    uniqueIndex("rider_vehicle_change_pending_unique").on(t.riderId).where(sql`${t.status} = 'PENDING'`),
    check("rider_vehicle_change_status_chk", sql`${t.status} in ('PENDING','APPROVED','REJECTED')`),
  ],
);

export const riderBenefitPrograms = pgTable(
  "rider_benefit_programs",
  {
    id: pk(),
    name: text("name").notNull(),
    kind: text("kind").notNull(), // INSURANCE | VEHICLE_RENTAL | MEDICAL | OTHER
    providerName: text("provider_name"),
    description: text("description").notNull(),
    eligibility: text("eligibility").notNull(),
    contactUrl: text("contact_url"),
    contactPhone: text("contact_phone"),
    status: text("status").notNull().default("ACTIVE"), // ACTIVE | PAUSED | CLOSED
    createdBy: uuid("created_by").references(() => adminUsers.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("rider_benefits_status_idx").on(t.status),
    check("rider_benefits_kind_chk", sql`${t.kind} in ('INSURANCE','VEHICLE_RENTAL','MEDICAL','OTHER')`),
    check("rider_benefits_status_chk", sql`${t.status} in ('ACTIVE','PAUSED','CLOSED')`),
  ],
);

export const riderBenefitEnrollments = pgTable(
  "rider_benefit_enrollments",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    benefitId: uuid("benefit_id").notNull().references(() => riderBenefitPrograms.id),
    status: text("status").notNull().default("REQUESTED"), // REQUESTED | CONTACTED | ENROLLED | DECLINED | CLOSED
    riderNote: text("rider_note"),
    adminNote: text("admin_note"),
    decidedBy: uuid("decided_by").references(() => adminUsers.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("rider_benefit_enrollments_rider_idx").on(t.riderId, t.createdAt),
    index("rider_benefit_enrollments_status_idx").on(t.status, t.updatedAt),
    uniqueIndex("rider_benefit_enrollments_open_unique")
      .on(t.riderId, t.benefitId)
      .where(sql`${t.status} in ('REQUESTED','CONTACTED','ENROLLED')`),
    check("rider_benefit_enrollments_status_chk", sql`${t.status} in ('REQUESTED','CONTACTED','ENROLLED','DECLINED','CLOSED')`),
  ],
);

/* ───────────── Notifications, outbox, audit, idempotency ───────────── */
export const riderPushTokens = pgTable(
  "rider_push_tokens",
  {
    id: pk(),
    riderId: uuid("rider_id").notNull().references(() => riders.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    platform: text("platform").notNull(), // ANDROID | IOS | WEB
    deviceLabel: text("device_label"),
    sessionId: uuid("session_id").references(() => riderSessions.id, { onDelete: "set null" }),
    lastSeenAt: ts("last_seen_at").defaultNow().notNull(),
    failureCount: integer("failure_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("rider_push_tokens_rider_idx").on(t.riderId), index("rider_push_tokens_session_idx").on(t.sessionId)],
);

export const notifications = pgTable(
  "delivery_notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    recipientType: text("recipient_type").notNull(), // RIDER | MERCHANT | ADMIN
    recipientId: text("recipient_id").notNull(),
    channel: text("channel").notNull().default("IN_APP"), // IN_APP | PUSH | SMS
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    data: jsonb("data"),
    status: text("status").notNull().default("PENDING"), // PENDING | SENT | FAILED | NOT_CONFIGURED
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: ts("next_attempt_at").defaultNow().notNull(),
    readAt: ts("read_at"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_recipient_idx").on(t.recipientType, t.recipientId, t.id),
    index("notifications_queue_idx").on(t.status, t.channel, t.nextAttemptAt),
  ],
);

export const outboundEvents = pgTable(
  "outbound_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    topic: text("topic").notNull(),
    version: integer("version").notNull().default(1),
    marketplaceOrderId: text("marketplace_order_id").notNull(),
    taskId: uuid("task_id").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("PENDING"), // PENDING | SENT | FAILED | HELD
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").defaultNow().notNull(),
    lastError: text("last_error"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [index("outbound_queue_idx").on(t.status, t.nextAttemptAt), index("outbound_order_idx").on(t.marketplaceOrderId)],
);

export const auditLogs = pgTable(
  "delivery_audit_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    ip: text("ip"),
    payload: jsonb("payload"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_entity_idx").on(t.entityType, t.entityId), index("audit_created_idx").on(t.createdAt)],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: pk(),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    statusCode: integer("status_code").notNull(),
    response: jsonb("response"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("idempotency_scope_key").on(t.scope, t.key)],
);
