# Architecture

## 0. Repository assessment (Phase 0 – evidence)
The repository at the start of this work was an **empty Next.js 16 + PostgreSQL (Drizzle) template**: one `/api/health` route,
empty `schema.ts`, no auth, no orders, no restaurants, no payments, no deployment config. **There is no Savour Marketplace or
Merchant code in this repository**, so nothing existed to inspect, reuse or break. Decisions that follow from that:

* The delivery domain is built here as a **modular monolith** (Next.js App Router + Drizzle/PostgreSQL) – no microservices.
* Marketplace remains authoritative for orders/payments/customers/restaurants. Delivery tasks store only an **opaque reference**
  (`marketplace_order_id`, `restaurant_id`) plus the minimum snapshot needed to operate a delivery (addresses, coordinates, contact).
  No customer order, item, total or payment table exists here, and nothing in the delivery domain can mutate payment state.
* Integration is a **signed HTTP contract + transactional outbox** (see API.md). The Marketplace/Merchant codebases must adopt it;
  that work cannot be done from this repo and is listed as an external activation item.
* Rider app: the brief prefers React Native/Expo. Expo cannot be built, signed or device-tested in this environment, and I will not
  claim an untested native app. The rider client is therefore a **mobile-first PWA** over a client-agnostic REST+SSE API so an Expo client
  can be added without backend change (see DEPLOYMENT.md → Android).

## Modules (`src/modules`)
| Module | Responsibility |
|---|---|
| `auth` | Rider phone-OTP + bearer sessions; admin password + httpOnly session cookie + RBAC; HMAC service auth |
| `riders` | Onboarding, documents (private storage), bank (AES-256-GCM), review/approve/suspend/reactivate |
| `availability` | Status machine, location ingest (validation, plausibility, privacy), service-area gate |
| `dispatch` (+ `lib/dispatch-core`) | Candidate query, eligibility, deterministic ranking, offers, accept/reject/expiry, reassignment, manual dispatch |
| `phase4-analytics` (+ `lib/phase4-core`) | Same-restaurant two-order batch limits, confidence-labelled demand forecasts, advisory positioning, aggregate delivery-efficiency metrics |
| `lifecycle` | Arrive/pickup/start/complete, OTP, geofence + audited exceptions, cancel, fail, force-complete, rider-safe views |
| `marketplace` | Delivery request intake (idempotent), eligibility, customer/merchant views, ETA, cancel, OTP refresh |
| `finance` (+ `lib/compensation-core`) | Rule-based compensation, append-only ledger, balances, payouts, batches, adjustments (maker–checker), reconciliation |
| `ops` | Dashboard, live map, deliveries, incidents, support, audit, configuration |
| `worker` | Offer expiry, dispatch retries, stale riders, delay detection, outbox, notifications, retention |
| `core`, `config`, `storage`, `sms` | Audit/events/notify/outbox, config + baseline, private files, SMS provider abstraction |

## Delivery lifecycle
```
Marketplace → POST /marketplace/deliveries → task SEARCHING → dispatch → OFFERED → (accept) ASSIGNED
 → start-pickup EN_ROUTE_PICKUP → arrive AT_RESTAURANT → pickup PICKED_UP → start-delivery DELIVERING → complete DELIVERED
 side exits: CANCELLED (marketplace/ops/rider-release), FAILED (customer unreachable/address), UNASSIGNABLE (dispatch exhausted → incident + ops alert)
```
Status mapping to customer tracking: `src/lib/constants.ts → CUSTOMER_STATUS_MAP`. Delivery status never writes order/payment status.

## Concurrency & integrity (enforced by PostgreSQL, not just code)
* `assign_one_live_per_task` – partial unique index: at most one OFFERED/ACCEPTED assignment per task.
* `assign_one_offer_per_rider`, `assign_one_active_per_rider` – one open offer and one active assignment per rider. A single assignment may link at most two same-restaurant tasks; `delivery_assignment_tasks_active_task_unique` prevents a task being owned by multiple live batches.
* The batch link trigger enforces same-restaurant membership and a two-task ceiling. Rider accept/reject and offer expiry lock/update every member in one transaction. Each delivery retains its own lifecycle, OTP and status.
* Dispatch/accept/transition run in transactions with `SELECT … FOR UPDATE` (task, assignment, rider availability); dispatch uses `SKIP LOCKED` + savepoints.
* `rider_earnings_ledger`, `delivery_events`, `delivery_audit_logs` are **append-only** (trigger raises on UPDATE/DELETE); ledger has a unique `idempotency_key`.
* `idempotency_keys`, unique `marketplace_order_id`: repeat Marketplace requests return the existing task.
* Check constraints on onboarding/availability/task status; FKs everywhere.

## Dispatch
Eligibility (all must hold): approved · AVAILABLE · fresh location (≤ `maxLocationAgeSec`) · accuracy ≤ limit · approved service area == task area ·
vehicle allowed · no open offer · below `maxActiveAssignments` (=1 active assignment/batch) · within search radius · has not declined any task in the offer.
Score = Σ weight × [pickup proximity, workload, 30-day acceptance rate, idle time, ETA-vs-food-ready alignment]; ties → nearest → id (deterministic). Each weighted factor is retained in internal assignment `scoreDetail` and exposed only to authorized dispatch admins as an explanation.
Offers are held until `dispatchLeadMinutes` before expected readiness (order preparation awareness). Radius expands each empty round;
exhaustion (offers or time) → `UNASSIGNABLE` + HIGH incident. Three consecutive unanswered offers park the rider (`TEMPORARILY_UNAVAILABLE`).
Automatic batching pairs due orders for the same restaurant only when estimated extra drop-route time is at most 10 minutes. A batch produces one rider offer; accept/reject applies to every order, while subsequent lifecycle/OTP actions remain per-order. The batch route estimate uses the configured average speed and circuity factor.
All dispatch parameters are editable in Console → Configuration (validated by zod; audited). Scores are never returned to riders/customers.

## Aggregate dispatch intelligence
Demand forecasts use up to 28 days of same-weekday/same-IST-hour order counts; fewer than three matching days returns a null forecast and `INSUFFICIENT_DATA`, with sample count and confidence shown. Delivery efficiency uses seven-day aggregate task metrics. Positioning suggestions compare three-hour service-area demand with available-rider counts and expose service-area centers only; they never read or expose individual location history and never move or assign riders.

## Realtime
* Rider: authenticated SSE `/api/rider/stream` (header auth, monotonic ids, `Last-Event-ID` resume, ping, 4-min cap → reconnect).
  Server tails the rider's own `delivery_notifications` rows (multi-instance safe, no in-memory bus). Client falls back to polling (6 s when available/active, 20 s otherwise, paused when hidden).
* Customer: signed link `/track/<token>` polls every 10 s; Marketplace polls the HMAC tracking API and receives outbox events.
* Admin: 6–15 s polling (visible tab only). **Rider location is never broadcast on any shared channel.**
* Scale note: per-connection 2 s DB poll is fine for a city fleet; move to Postgres `LISTEN/NOTIFY` or Redis pub/sub beyond ~2k concurrent riders.

## GPS & privacy
Tracking runs only while online/on-task, with explicit consent captured at onboarding and a disclosure before first go-online. Server rejects points while OFFLINE,
future/old timestamps, null-island, and >55 m/s jumps. Offline → `rider_current_location` row deleted, client buffer cleared. `rider_locations` retention default
7 days (purged by worker). Customer/merchant views get only a fresh (≤2×maxAge) position, otherwise “tracking temporarily unavailable” and **no ETA**.

## Security model
* Rider: OTP (HMAC-hashed, 5-min TTL, 5 attempts, 3/10 min/phone, per-IP limits), 30-day revocable device sessions, instant revoke on suspend/deactivate.
* Admin: scrypt passwords, lockout, 12 h session, SameSite=Strict + Origin check, roles SUPER_ADMIN/OPS/FINANCE/SUPPORT (see `auth.ts` PERMS). Map/GPS requires `map.view`; customer details masked without `deliveries.manage`; document views are audited.
* Services: HMAC-SHA256 over `ts.METHOD.path.restaurantId.body`, ±300 s window; merchant calls are hard-scoped to the signed restaurant id (cross-restaurant → 404).
* Data: bank/customer phone AES-256-GCM at rest; documents in private storage (never public, magic-byte validated, served only via audited admin endpoint); no PII in logs.
* Delivery OTP: HMAC-derived from (task, version) – never stored; 6 digits, TTL, attempt lockout, server verified; refresh via Marketplace.
* Other riders' tasks/offers/tickets return **404** (no existence leak).

## Known risks / limits
1. Marketplace/Merchant not in repo → contract unverified against their real code. 2. PWA cannot guarantee background GPS. 3. OSM tiles are for dev; use a paid/allowed tile or Google Maps in production. 4. In-process rate limiter is per-instance (OTP flows are additionally DB-limited). 5. Local-disk document storage needs S3/GCS for multi-instance. 6. Initial compensation/dispatch values are editable starting points, not business-approved rates.
