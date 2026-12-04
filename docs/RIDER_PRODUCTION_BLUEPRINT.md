# Savour Rider — Production Blueprint (for approval)

Status: **PROPOSED — no code or database changes authorised yet.**
Date: 2026-12-01

## 0. What this document is

A complete rider-domain design to approve **before** implementation: screens, APIs, database tables, admin controls, reliability/security work, and exact integration points with the existing **Marketplace → Merchant → POS** order flow.

It is grounded in the current code:

| Repo | Finding |
|---|---|
| `savour-rider-app` (this repo) | Expo SDK 52 / RN 0.76.x front end only. Frontend foundations exist; no backend. |
| `Marketplace` | Next.js 16 + Postgres/Drizzle, authoritative for orders, payments, POS and Merchant integration. No rider/dispatch domain. `orders.riderName` is a reserved, unused placeholder. |
| `Merchant` | Proxies paired orders from Marketplace; rejects direct courier events for paired businesses. Has a verified delivery facts model (`delivery_events`) but no riders. |
| `Payment`, `Dash`, `Admin Dashboard`, `QRA`, `Resto`, `Orders`, `KDS` | Frontend prototypes only. Dash has a mocked rider roster; Resto has `Ready → Out for Delivery`; Payment has a cash-tender model. No backend to extend. |

Small fix already applied in this workspace while diagnosing the 404: `src/api.ts` now normalises a trailing slash on `EXPO_PUBLIC_API_URL` and reports 404s with method/path; `.env.example` and a README note were added. Nothing else has been changed.

---

## 1. Architecture decision (primary approval item)

### 1.1 Recommendation

Build the rider backend **inside the existing Marketplace repo**, as a self-contained rider domain. Do **not** create a second order database and do **not** modify Merchant or POS workflows.

- Marketplace stays the **single source of truth** for orders, money, customers, restaurants, POS status and Merchant integration.
- The rider domain owns **riders, dispatch, assignments, location, proof, earnings ledger, COD reconciliation, support and safety incidents**.
- Rider tables are **additive** and reference `orders.id` / `orders.code`. No existing table is repurposed. `orders.riderName` remains unused.
- Rider state is written back to the order only through the **existing canonical transition functions**, with deterministic idempotency keys and the existing forward-only guards.

### 1.2 Why not a separate service or a new order DB

- A separate order DB would diverge from Marketplace/Merchant/POS and create reconciliation disputes.
- Marketplace already has the required primitives: Drizzle/Postgres, hand-written SQL migrations, HMAC webhooks, DB-backed durable delivery journals with `FOR UPDATE SKIP LOCKED`, cron drains, session tables, `x-order-token`, `VAPID_*` web-push config and ops/cron auth. Reusing them avoids inventing a second reliability stack.
- Merchant explicitly rejects direct provider/courier events for paired businesses, so rider write-back must pass through Marketplace regardless.

### 1.3 URL convention (approve)

Keep the rider app's existing paths (`/rider/...`) and set:

```env
EXPO_PUBLIC_API_URL=https://<marketplace-origin>/api
```

So the app calls `<origin>/api/rider/me`, `<origin>/api/rider/offers/current`, etc. This avoids changing every path in `src/api.ts`; only the env value changes. Admin/internal routes live at `/api/admin/rider/*`, `/api/internal/rider/*`, `/api/cron/rider-drain`.

**Alternative if rejected:** add top-level `/rider/*` aliases in Next.js. Not recommended — it duplicates routing and breaks Marketplace's `/api/*` convention.

### 1.4 Code organisation inside Marketplace (additive)

```
src/app/api/rider/**                rider-facing routes (bearer token)
src/app/api/admin/rider/**          admin routes (ops/admin token)
src/app/api/internal/rider/**       worker-to-worker routes (service token)
src/app/api/cron/rider-drain/**     scheduled drain (CRON_SECRET / ops token)
src/db/rider/tables.ts              new rider tables (Drizzle)
src/db/rider/transitions.ts         assignment state machine + guards
src/db/rider/dispatch.ts            offer fanout, expiry, reassignment
src/db/rider/earnings.ts            pay ledger, COD, payouts
src/lib/rider/auth.ts               OTP, sessions, refresh, revocation
src/lib/rider/idempotency.ts        deterministic keys + result cache
src/lib/rider/location.ts           validation, dedupe, retention
src/lib/rider/notifications.ts      push/inbox delivery
src/db/migrations/00xx_rider_*.sql  hand-written SQL (Marketplace convention)
```

`src/db/schema.ts` re-exports the rider tables so the existing `drizzle.config.ts` keeps working. `src/instrumentation.ts` gains a rider drain for long-lived Node; Vercel uses a cron route plus an external scheduler (see §9.3).

---

## 2. Order-state integration contract (critical semantics)

Existing Marketplace/Merchant semantics must be preserved:

- `OUT_FOR_DELIVERY` means **pickup confirmed / handed over**. It does **not** mean "rider assigned", and it never claims a rider name, ETA or live location.
- `DELIVERED` / `COMPLETED` are reached only after verified pickup and verified delivery.
- POS status transitions are forward-only and terminal states are immutable; all writes are deduped by event id.
- Merchant paired orders are written through `PATCH /api/integration/merchant/orders` using `action`, `expectedStatus`, `orderCode`, `idempotencyKey`.

### 2.1 Required event flow

| # | Trigger | Rider-domain action | Order write-back | Guard |
|---|---|---|---|---|
| 1 | Order becomes `READY` (POS webhook via `db/pos-delivery.ts`, or Merchant `MARK_READY` via `db/merchant-orders.ts`), `fulfilment=delivery`, payment eligible | Insert `rider_dispatch_jobs` row **in the same DB transaction** as the status change (outbox) | None | One open job per order |
| 2 | Dispatch worker offers to eligible riders | Insert `rider_offers`; expire after TTL | None | One active offer per (job, rider) |
| 3 | Rider accepts | Atomically create `rider_assignments`; reject other offers, close job | **Do not** change order status | Unique active assignment per order and per rider; `FOR UPDATE SKIP LOCKED` |
| 4 | Rider taps "I've arrived" | Event `ARRIVED_RESTAURANT`, location snapshot | None | Assignment must be `ASSIGNED/TO_RESTAURANT` |
| 5 | Rider confirms pickup (QR/PIN) | Event `PICKUP_CONFIRMED`, set `pickedUpAt` | `CONFIRM_PICKUP` → `OUT_FOR_DELIVERY`. Paired businesses: forwarded through existing Merchant integration action; POS-connected: canonical `applyOrderStatusTransition` | Requires arrived event + valid pickup code + idempotency key |
| 6 | Rider enters customer OTP | Verify hash server-side, event `DELIVERY_COMPLETED`, record COD | `CONFIRM_DELIVERY` → `DELIVERED` → `COMPLETED`; existing loyalty/referral settlement hooks run unchanged | OTP attempts limited, OTP not stored in plain text |
| 7 | Failure / customer unavailable / restaurant unavailable | Event `FAILED` with reason + proof | `CANCELLED` only through canonical cancel path; no direct POS flip | Admin-controlled reason codes |
| 8 | Return to restaurant | Event `RETURNED`, proof, COD/order disposition | Order stays terminal/failed; reconciliation row created | Requires prior pickup or explicit admin approval |

**Rule:** the rider domain never writes `orders.status`, `orders.integrationStatus`, `marketplacePayments.status` or `posDeliveryStatus` directly. It calls the existing functions with `source = 'RIDER'` and a deterministic idempotency key.

Payment eligibility: COD orders are always eligible; online orders only when `paymentStatus = PAID`. Reuse the existing COD switch route only for failed/unpaid online payments; never mark a payment paid from rider input.

---

## 3. Rider app screens

Suffixes: **[E]** already exists (needs hardening), **[N]** new, **[X]** exception flow.

### 3.1 Authentication & onboarding

| Screen | Status | Required content / actions |
|---|---|---|
| Splash / session restore | [E] | SecureStore token → `GET /rider/me`; refresh token before giving up; remote-revoked session → login. |
| OTP login | [E] | 10-digit `+91` phone, rate-limited request, 6-digit verify, resend cooldown, clear error states. |
| Registration — basic details | [N] | Full name, email, city/zone, emergency contact, vehicle type/number. |
| Registration — documents | [N] | Aadhaar, driving licence, vehicle RC, insurance, profile photo; signed upload URLs; per-document status; expiry dates. |
| Registration — payout details | [N] | Account holder, account number, IFSC, UPI ID; encrypted at rest; verification status. |
| Registration — review & submit | [N] | Summary, consent, privacy/location-data notice, submit → `INCOMPLETE → PENDING`. |
| Verification status | [E] | Pending / approved / rejected / suspended; rejection reasons with "fix and resubmit"; support link. |

### 3.2 Daily operations

| Screen | Status | Required content / actions |
|---|---|---|
| Home / availability | [E] | Online/offline switch, GPS state banner, stale-data banner, active delivery priority, earnings summary. |
| Offer card | [E] | Countdown from server `expiresAt`, restaurant/pickup/drop, distances, payout, accept/reject with stable idempotency keys. |
| Active delivery — to restaurant | [E] | Order code, restaurant address, in-app route preview (fallback: Google Maps hand-off), "arrived" action with location snapshot. |
| Active delivery — pickup | [E/X] | Pickup QR/PIN verification, order-item checklist, "not ready" exception, restaurant masked call. |
| Active delivery — to customer | [E] | Customer masked address/phone, route preview, OTP field, delivery instructions, COD amount to collect. |
| Delivery completion | [E/X] | OTP verify, COD entry + denomination tally, proof capture, success receipt. |
| Earnings summary | [E] | Today/week/payable/pending. |
| Earnings history | [N] | Date-filtered entries; tap → per-delivery breakdown (fee, distance, time, incentive, tip, deduction). |
| Incentives | [N] | Active rules, progress, estimated bonus, exclusions. |
| Profile & documents | [N] | Editable profile, document status/expiry, replacement upload, bank details, session/device list, sign out everywhere. |
| Notifications | [N] | Push opt-in, notification inbox, deep links to offer/delivery. |
| Help centre / support | [N] | FAQs, ticket list, new ticket, ticket thread, attachment upload. |
| SOS | [N] | One-touch incident with live coordinates, acknowledgement state, support callback. |

### 3.3 Exception flows (must exist before pilot)

| Screen / flow | Trigger | Required behaviour |
|---|---|---|
| Customer unavailable [X] | OTP fails / no answer | Retry timer, masked call, "mark unavailable" with reason + photo/GPS proof → failed/return workflow. |
| Delivery OTP recovery [X] | Customer lost OTP | Rider requests resend; server sends to customer via existing notification channel; OTP never shown to rider except masked hint; admin escalation after N attempts. |
| Restaurant unavailable / order not ready [X] | At restaurant, order not prepared | "Not ready" reason, wait timer, contact restaurant, offer expiry/reassign path, no pickup confirmation. |
| Return to restaurant [X] | Failed delivery with order in hand | Return address, proof photo, COD disposition, admin-acknowledged completion. |
| Report a delivery problem [X] | Any stage | Category, note, photos, location snapshot → support ticket linked to assignment. |
| Cash reconciliation [N/X] | COD order | Collected amount, denomination tally, due/short status, deposit reference, history. |

Map decision required: in-app route preview needs a map library (`react-native-maps` with Google keys, or a WebView-based map). Keep the existing `google.navigation:` / Google Maps web hand-off as a permanent fallback.

---

## 4. API contract (rider app)

Base: `EXPO_PUBLIC_API_URL` = `<marketplace-origin>/api`. All rider routes require `Authorization: Bearer <token>` unless marked. All mutations accept `Idempotency-Key`; repeats return the cached result from `rider_action_results`.

### 4.1 Auth & rider identity

| Method | Path | Request → Response |
|---|---|---|
| POST | `/rider/auth/otp/request` | `{phone}` → `{sent, expiresIn}`; rate-limited by phone + IP hash |
| POST | `/rider/auth/otp/verify` | `{phone, code}` → `{token, refreshToken, rider}`; 6-digit hash, attempt limit |
| POST | `/rider/auth/refresh` | `{refreshToken}` → `{token, refreshToken?}`; rotation + reuse detection |
| POST | `/rider/auth/logout` | `{}` → `{}`; revokes current session; `all: true` revokes all devices |
| GET | `/rider/me` | → `Rider` incl. `onboarding`, `status`, `zone`, approval state |
| GET | `/rider/onboarding/status` | → `{onboarding, documents[], rejectionReasons[]}` |
| PATCH | `/rider/profile` | `{fullName, email, city, vehicleType, vehicleNumber, emergencyContact}` → `Rider` |
| POST | `/rider/documents/upload-url` | `{type, contentType}` → `{documentId, uploadUrl, expiresAt}` (short-lived signed URL, private storage) |
| GET | `/rider/documents` | → `RiderDocument[]` with status/expiry |
| DELETE | `/rider/documents/:id` | → `{}` (only when `PENDING/REJECTED`) |
| GET | `/rider/bank` | → `BankAccount` (masked account number) |
| POST | `/rider/bank` | `{accountHolder, accountNumber, ifsc, upiId}` → `BankAccount` |
| GET | `/rider/sessions` | → active devices; `DELETE /rider/sessions/:id` revokes one |

### 4.2 Availability & location

| Method | Path | Request → Response |
|---|---|---|
| POST | `/rider/availability` | `{status, lat?, lng?}` → `Rider`; only `OFFLINE ↔ AVAILABLE` from app; server owns operational states |
| POST | `/rider/location` | `{points: [{id, lat, lng, acc, ts}]}` → `{ackIds[], serverTime, nextIntervalMs?}`; client deletes only acked points |
| GET | `/rider/location/config` | → `{foregroundIntervalMs, backgroundIntervalMs, accuracy, retentionDays}` |

### 4.3 Offers & deliveries

| Method | Path | Request → Response |
|---|---|---|
| GET | `/rider/offers/current` | → `{offer: Offer \| null, serverTime}` |
| POST | `/rider/offers/:id/accept` | `{}` → `{delivery}`; stable key `${offerId}:ACCEPT` |
| POST | `/rider/offers/:id/reject` | `{reason?}` → `{}`; key `${offerId}:REJECT` |
| GET | `/rider/deliveries/active` | → `{delivery: Delivery \| null}`; includes `stage`, `orderCode`, addresses, OTP hint, COD amount, contacts |
| POST | `/rider/deliveries/:id/arrived` | `{lat, lng, acc}` → `Delivery`; key `${id}:ARRIVED` |
| POST | `/rider/deliveries/:id/pickup` | `{pickupCode}` → `Delivery`; key `${id}:PICKUP_CONFIRMED` |
| POST | `/rider/deliveries/:id/complete` | `{otp, codCollectedPaise?, proof?}` → `{delivery, earningsEntry}`; key `${id}:DELIVERED` |
| POST | `/rider/deliveries/:id/failed` | `{reasonCode, note, proof}` → `Delivery`; key `${id}:FAILED:${reasonCode}` |
| POST | `/rider/deliveries/:id/returned` | `{proof, codDisposition}` → `Delivery`; key `${id}:RETURNED` |
| POST | `/rider/deliveries/:id/otp/resend` | `{}` → `{sent}`; server-side customer notification, attempt limit |
| GET | `/rider/deliveries/:id/contacts` | → `{restaurant: {maskedPhone, callToken}, customer: {...}}`; actual call via server relay |
| GET | `/rider/deliveries/:id/history` | → event list for the assignment |

### 4.4 Offline recovery, money, support

| Method | Path | Request → Response |
|---|---|---|
| GET | `/rider/actions/:idempotencyKey` | → `{status, response, error}`; lets the app recover a request that succeeded but whose response was lost |
| POST | `/rider/actions/sync` | `{actions: [{key, path, method, body}]}` → per-key results; bounded batch |
| GET | `/rider/earnings/summary` | → `Earnings` (today, week, pending, payable, deliveriesToday) |
| GET | `/rider/earnings/entries?from&to` | → `EarningsEntry[]` |
| GET | `/rider/earnings/:deliveryId` | → `EarningsEntry[]` + order reference + COD status |
| GET | `/rider/incentives` | → `{rules[], progress[]}` |
| GET | `/rider/cod` | → `{duePaise, depositedPaise, shortPaise, entries[]}` |
| POST | `/rider/cod/:assignmentId/deposit` | `{amountPaise, reference}` → reconciliation row |
| GET | `/rider/support/tickets` | → `Ticket[]` |
| POST | `/rider/support/tickets` | `{category, subject, body, assignmentId?, attachments[]}` → `Ticket` |
| POST | `/rider/support/tickets/:id/messages` | `{body, attachments?}` → `Ticket` |
| POST | `/rider/sos` | `{lat, lng, assignmentId?}` → `{incidentId}`; admin alert |
| POST | `/rider/notifications/register` | `{token, platform}` → `{}` |
| GET | `/rider/notifications` | → `Notification[]` |
| PATCH | `/rider/notifications/:id/read` | → `{}` |

### 4.5 Internal / cron / admin

| Audience | Endpoints |
|---|---|
| Internal (service token) | `POST /api/internal/rider/dispatch/enqueue`, `.../expire`, `.../reassign`, `POST /api/internal/rider/notifications/deliver`, `GET /api/internal/rider/health` |
| Cron (`CRON_SECRET` or ops token) | `POST /api/cron/rider-drain` — expires offers, reassigns, flushes push/location journals, reconciles stale heartbeats |
| Admin (ops/admin token) | `GET/POST /api/admin/rider/riders`, `GET/PATCH /api/admin/rider/riders/:id`, `GET /api/admin/rider/documents`, `POST /api/admin/rider/documents/:id/review`, `GET /api/admin/rider/assignments`, `POST /api/admin/rider/assignments/:id/cancel`, `GET/PATCH /api/admin/rider/config`, `GET /api/admin/rider/earnings`, `POST /api/admin/rider/earnings/adjustments`, `GET /api/admin/rider/cod`, `POST /api/admin/rider/cod/:id/reconcile`, `GET /api/admin/rider/payouts`, `POST /api/admin/rider/payouts/:id/process`, `GET/PATCH /api/admin/rider/disputes`, `GET /api/admin/rider/sos`, `GET /api/admin/rider/audit` |

---

## 5. Database design (all new tables, additive)

Drizzle definitions in `src/db/rider/tables.ts`, re-exported from `src/db/schema.ts`; hand-written SQL migrations in `src/db/migrations/` following the Marketplace convention. Money is integer paise; timestamps are `timestamptz`.

### 5.1 Identity & onboarding

| Table | Key columns / constraints |
|---|---|
| `rider_sessions` | `id uuid PK`, `riderId FK riders`, `tokenHash unique`, `refreshTokenHash`, `expiresAt`, `idleExpiresAt`, `revokedAt`, `lastUsedAt`, `deviceInfo`. Mirrors Marketplace session hashing. |
| `rider_auth_challenges` | `id uuid PK`, `phoneE164`, `codeHash`, `attempts int`, `expiresAt`, `consumedAt`, `ipHash`, `createdAt`; partial index on active `(phoneE164, expiresAt)`. |
| `riders` | `id uuid PK`, `phoneE164 unique`, `fullName`, `email`, `onboarding` (`INCOMPLETE\|PENDING\|APPROVED\|REJECTED\|SUSPENDED\|DEACTIVATED`), `availability` (`OFFLINE\|AVAILABLE\|ASSIGNED\|...`), `zoneId`, `vehicleType`, `vehicleNumber`, `approvedBy`, `approvedAt`, `lastLocationAt`, `createdAt`, `updatedAt`, `deletedAt`. |
| `rider_documents` | `id uuid PK`, `riderId FK`, `type` (`AADHAAR\|DRIVING_LICENCE\|VEHICLE_RC\|INSURANCE\|PROFILE_PHOTO`), `storageKey`, `status` (`PENDING\|VERIFIED\|REJECTED\|EXPIRED`), `reviewerId`, `reviewedAt`, `rejectionReason`, `expiresAt`, `createdAt`, `updatedAt`. |
| `rider_bank_accounts` | `id uuid PK`, `riderId unique FK`, `accountHolder`, `accountNumberEncrypted`, `ifsc`, `upiId`, `verificationStatus`, `createdAt`, `updatedAt`. |
| `rider_zones` | `id uuid PK`, `name`, `boundary jsonb`, `active`, `createdAt`. |

### 5.2 Location

| Table | Key columns / constraints |
|---|---|
| `rider_locations` | `id bigserial PK`, `riderId FK`, `clientPointId text`, `lat`, `lng`, `accuracyM`, `heading`, `speed`, `recordedAt`, `receivedAt`, `source`. Unique `(riderId, clientPointId)`; indexes `(riderId, recordedAt desc)`, `(receivedAt)`. Raw retention configurable (default 30 days). |
| `rider_location_deliveries` | DB-backed journal like `marketplace_pos_payment_deliveries`: `eventId`, `locationId`, `consumer` (`CUSTOMER_TRACKING`), `status PENDING/DELIVERED/FAILED`, `attempts`, `nextAttemptAt`, `lastError`, `deliveredAt`, `payload`. Claimed with `FOR UPDATE SKIP LOCKED`. |

### 5.3 Dispatch & assignments

| Table | Key columns / constraints |
|---|---|
| `rider_dispatch_jobs` | `id uuid PK`, `orderId FK orders`, `orderCode`, `restaurantId`, `zoneId`, `status PENDING/OFFERING/ASSIGNED/EXPIRED/CANCELLED/COMPLETED`, `availableAt`, `deadlineAt`, `attempts`, `createdAt`, `updatedAt`. Partial unique index on `(orderId)` where status is open. |
| `rider_offers` | `id uuid PK`, `jobId FK`, `riderId FK`, `orderId FK`, `status PENDING/ACCEPTED/REJECTED/EXPIRED/CANCELLED`, `payoutPaise`, `pickupKm`, `tripKm`, `expiresAt`, `decidedAt`, `idempotencyKey`; unique `(jobId, riderId)`. |
| `rider_assignments` | `id uuid PK`, `offerId unique FK`, `jobId FK`, `orderId FK`, `riderId FK`, `status ASSIGNED/TO_RESTAURANT/AT_RESTAURANT/PICKED_UP/TO_CUSTOMER/DELIVERED/FAILED/CANCELLED/RETURNED`, `version int`, `pickupCodeHash`, `deliveryOtpHash`, `otpAttempts`, `codAmountPaise`, `codCollectedPaise`, stage timestamps, `failureReason`, `createdAt`, `updatedAt`. **Partial unique index on `orderId` where status is non-terminal; partial unique on `riderId` where status is non-terminal** — this is the concurrency guard against double assignment. |
| `rider_delivery_events` | `id uuid PK`, `assignmentId FK`, `riderId`, `orderId`, `eventType`, `payload jsonb`, `locationSnapshot jsonb`, `idempotencyKey`, `occurredAt`, `createdAt`, `source`. Unique `(assignmentId, idempotencyKey)` — mirrors Merchant's `delivery_events`. |
| `rider_action_results` | `idempotencyKey text PK`, `riderId`, `action`, `requestHash`, `status PENDING/SUCCEEDED/FAILED`, `response jsonb`, `error jsonb`, `createdAt`, `updatedAt`. Repeat requests return the stored result. |

### 5.4 Money & operations

| Table | Key columns / constraints |
|---|---|
| `rider_earnings_entries` | `id uuid PK`, `riderId`, `assignmentId`, `orderId`, `type DELIVERY_FEE/DISTANCE/TIME/INCENTIVE/TIP/DEDUCTION/COD_SHORTFALL/ADJUSTMENT`, `amountPaise`, `description`, `reference`, `earnedAt`, `createdAt`; unique on `(type, reference)` where reference present. |
| `rider_incentive_rules` | `id uuid PK`, `name`, `zoneId`, `config jsonb`, `active`, `startsAt`, `endsAt`, `createdAt`. |
| `rider_payouts` | `id uuid PK`, `riderId`, `bankAccountId`, `periodStart`, `periodEnd`, `amountPaise`, `status PENDING/PROCESSING/PAID/FAILED/RECONCILED`, `reference`, `processedAt`, `createdAt`. |
| `rider_cod_reconciliations` | `id uuid PK`, `assignmentId`, `orderId`, `riderId`, `collectedPaise`, `depositedPaise`, `duePaise`, `status DUE/DEPOSITED/SHORT/RECONCILED`, `reference`, `recordedAt`, `createdAt`. |
| `rider_support_tickets` / `rider_support_messages` | Ticket: `id`, `riderId`, `assignmentId?`, `category`, `severity`, `status OPEN/PENDING/RESOLVED/CLOSED`, `subject`, timestamps. Message: `id`, `ticketId`, `sender RIDER/ADMIN`, `body`, `attachments jsonb`, `createdAt`. |
| `rider_sos_incidents` | `id uuid PK`, `riderId`, `assignmentId?`, `lat`, `lng`, `status OPEN/ACKNOWLEDGED/RESOLVED`, `notes`, `createdAt`, `resolvedAt`. |
| `rider_push_tokens` | `id uuid PK`, `riderId`, `token unique`, `platform`, `lastSeenAt`, `createdAt`. |
| `rider_notifications` | `id uuid PK`, `riderId`, `type`, `title`, `body`, `payload jsonb`, `readAt`, `createdAt`. |
| `rider_audit_log` | Append-only: `id`, `actorType RIDER/ADMIN/SYSTEM`, `actorId`, `action`, `entityType`, `entityId`, `before jsonb`, `after jsonb`, `ipHash`, `createdAt`. |
| `rider_webhook_events` | `eventId unique`, `provider`, `eventType`, `payloadHash`, `status`, `receivedAt` — for any future inbound signed callbacks. |

No change to `orders`, `marketplacePayments` or Merchant tables. `orders.riderName` stays reserved.

---

## 6. Reliability & security work (Phase 1 must-haves)

These are design commitments; the corresponding code changes are **not** included in this blueprint approval.

### 6.1 GPS lifecycle — the blocking bug

Current code: `src/App.tsx:85` calls `startTracking()` on every 8–20s refresh; `src/location.ts:28` calls `stopTracking()` inside `startTracking()`; `src/location.ts:36` deletes the unsent buffer. Result: tracking restarts and buffered points are lost on every poll.

Fix design:

1. Module-level `activeConfig` in `src/location.ts`; `ensureTracking(onDelivery)` computes desired accuracy/intervals and **only calls `start/stop` when the desired config actually changes**.
2. Remove buffer deletion from `startTracking`. `stopTracking()` deletes the buffer **only** on explicit offline/logout, and even then flush first.
3. Add `id` (client UUID) to each buffered point; `/rider/location` returns `ackIds`; client removes **only acked** points, with retry/backoff and a max buffer size (existing `MAX = 200`).
4. `Home.load` calls `ensureTracking(!!a.delivery)`, never raw `startTracking`. `AppState` foreground/background calls `ensureTracking`, not restart.
5. Server validation: lat/lng range, `recordedAt` skew ≤ 5 min, accuracy threshold, dedupe by `(riderId, clientPointId)`, max plausible speed/haversine jump, suspicious-update audit event.
6. Retention/deletion policy: raw points 30 days, aggregates 90 days; rider deletion request removes location rows; privacy notice in onboarding.

### 6.2 Stable idempotency & offline recovery

- Replace `Date.now()` keys in `src/App.tsx:58` with deterministic keys from §4.3.
- Server stores results in `rider_action_results` before side effects where possible; concurrent duplicates return `PENDING` then the final result.
- App gains an AsyncStorage action outbox: `{key, path, method, body, attempts, nextAttemptAt}`; flush on connectivity/AppState; UI updates optimistically with rollback on terminal failure.
- `GET /rider/actions/:key` recovers "succeeded but response lost" cases.
- Accept/pickup/complete use DB row locks + partial unique indexes + `version` optimistic lock; no two riders can hold the same order and no rider can hold two active orders.

### 6.3 Sessions, OTP, rate limits

- Access token short-lived (suggest 24h), refresh token 30d with rotation and reuse detection; remote logout revokes sessions by hash.
- OTP: hashed at rest, 6-digit, expiry, attempt ceiling, per-phone and IP-hash budgets, resend cooldown; reuse Marketplace's edge rate-limit pattern (`proxy.ts` / `edge-policy-core.ts`).
- Admin/internal/cron endpoints use the existing ops-token/CRON-secret families; production fails closed.
- Document files in private storage with short-lived signed URLs; account numbers and documents encrypted; all review actions audited.

### 6.4 Monitoring

- Emit rider-domain security/audit events to `rider_audit_log`; operational alerts for dispatch backlog, failed drains, stale GPS, OTP abuse, SOS incidents and payout failures; health endpoint for the rider worker.

---

## 7. Admin controls

Build these as Marketplace admin pages/routes first (`/api/admin/rider/*`). The `Admin Dashboard` folder is a UI prototype with no backend; wire it later only if approved.

| Area | Controls |
|---|---|
| Riders | List/filter by zone/status/onboarding; view profile, documents, bank, sessions, earnings; approve/reject/suspend/deactivate; force logout; resubmit request. |
| Documents | Review queue with image preview, verify/reject with reason, expiry tracking, re-upload requests. |
| Dispatch | Live assignment board, offer/assignment timeline, expiry/reassign, manual assign/unassign, cancel with reason, dispatch config (radius, TTL, payout rules, zone polygons). |
| Live tracking | Rider map from validated `rider_locations`, stale GPS flags, customer tracking link status. |
| Money | Earnings entries, manual adjustments with reason, COD due/short/deposit reconciliation, payout runs and failure retry. |
| Support & safety | Tickets, disputes, SOS incidents with ack/resolve, audit trail per assignment. |
| Reporting | Deliveries, on-time rate, acceptance/expiry rate, incentives cost, COD outstanding, location-retention compliance. |

---

## 8. Build order and exit criteria

Follows your recommended phases, with concrete deliverables.

### Phase 1 — Fix existing app (before any live pilot)
- GPS lifecycle fix + ack-based buffer (§6.1), deterministic idempotency keys (§6.2), session refresh/revocation, offline action outbox, Android permission flow (foreground → background "Allow all the time"), battery-optimisation guidance.
- Base URL normalisation already applied; add `.env.example` value pointing at Marketplace `/api`.
- **Exit:** 30-minute background run with repeated refreshes keeps tracking active and loses zero points; airplane-mode action retries produce exactly one server effect.

### Phase 2 — Rider backend foundation
- Tables, migrations, auth/OTP/sessions, onboarding/documents/bank, `/rider/me`, profile, admin document review.
- **Exit:** a rider can register, upload documents, be approved and sign in; sessions expire/revoke correctly.

### Phase 3 — Dispatch
- Dispatch job outbox on `READY` (additive hook in `db/pos-delivery.ts` and `db/merchant-orders.ts`), offer fanout, TTL/expiry, atomic accept/reject, reassignment, concurrency indexes.
- **Exit:** two riders accepting the same offer results in exactly one assignment; expired offers reassign without duplicate orders; no POS/Merchant workflow regressions.

### Phase 4 — Delivery execution
- Arrived, QR/PIN pickup → `OUT_FOR_DELIVERY`, OTP completion → `DELIVERED/COMPLETED`, exception flows (failed, return, not ready, customer unavailable), masked calls, proof capture, OTP recovery.
- **Exit:** full state machine passes integration tests against both POS-connected and Marketplace-paired orders; Merchant receives no unexpected direct writes.

### Phase 5 — Live tracking & notifications
- Location ingestion/validation/dedupe, customer tracking projection via existing `x-order-token`, push registration + notification journals, location privacy/retention.
- **Exit:** customer can see near-live rider position; rider receives push offers while backgrounded; location data deleted on request.

### Phase 6 — Earnings & operations
- Earnings ledger, incentives, COD reconciliation, payouts, admin dashboard, disputes, audit reporting.
- **Exit:** every delivery produces a reconciled ledger entry; COD outstanding matches orders; payout run is idempotent.

### Phase 7 — Production launch
- Automated tests (unit, integration, security E2E), dependency upgrade review (current Expo SDK 52 / RN 0.76.x; `package.json` says 0.76.9 while the audit cited 0.76.5 — verify), EAS build config, CI/CD, icon/splash/store assets, privacy policy/terms, location retention notice, crash/analytics/monitoring, real Android device matrix (battery saver, weak network, backgrounding, termination), Play Store release.

---

## 9. Decisions needed before implementation

Please approve or amend:

1. **Hosting:** rider domain inside Marketplace repo (recommended) vs separate service.
2. **URL convention:** `EXPO_PUBLIC_API_URL=<origin>/api`, keeping app paths unchanged (recommended).
3. **SMS/OTP provider:** Marketplace has SMS webhook env vars — confirm the provider and sender template.
4. **Document storage:** private Supabase bucket with signed URLs (recommended) vs Marketplace media tables.
5. **Map:** `react-native-maps` with Google keys vs WebView map; keep external Maps hand-off as fallback.
6. **Push:** Expo/FCM for the native rider app vs existing `VAPID_*` web push; decide whether both are needed.
7. **Scheduling:** offer expiry needs sub-minute drains; Vercel Hobby's daily cron is insufficient. Approve external scheduler hitting `/api/cron/rider-drain` with `CRON_SECRET`, or Vercel Pro cron.
8. **Retention:** confirm raw GPS 30 days / aggregates 90 days and the deletion SLA.
9. **Payout rails:** confirm bank/UPI provider and reconciliation cadence.
10. **Scope of Merchant UI changes:** none for Phases 2–4 (recommended); optional read-only rider-status enrichment in a later phase, by separate approval.

---

## 10. Explicit non-goals for this approval

- No changes to Merchant or POS code/workflows in Phases 2–4.
- No new order database or duplicate order lifecycle.
- No fake/seeded riders, assignments or locations in production.
- No code, migration or environment changes until the decisions in §9 are approved.
