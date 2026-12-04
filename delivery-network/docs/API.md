# API reference

All responses: `{ "data": …, "requestId": "…" }` or `{ "error": { "code", "message", "details" }, "requestId" }`.
Status codes: 200/201 success · 400 validation · 401 unauthenticated · 403 forbidden · 404 not found (also used to hide others' resources) · 405 · 409 state conflict ·
410 expired · 413 too large · 422 business rule · 429 rate-limited (`Retry-After`) · 503 provider/integration not configured. Lists are paginated with `page` & `limit`.

## 1. Marketplace / Merchant → Delivery  (`/api/integration/*`)
**Signing**: headers `x-savour-timestamp` (unix s, ±300 s) and `x-savour-signature` = hex `HMAC_SHA256(secret, "<ts>.<METHOD>.<pathname>.<restaurantId or ''>.<raw body>")`.
Marketplace uses `MARKETPLACE_WEBHOOK_SECRET`; Merchant uses `MERCHANT_API_SECRET` plus `x-savour-restaurant-id` (included in the signature and used as a hard scope).
Reference signer: `scripts/send-delivery-request.mjs`.

| Method & path | Purpose |
|---|---|
| `POST marketplace/deliveries` | **Delivery request (event v1)** – idempotent on `marketplaceOrderId` (201 new / 200 replay) |
| `GET marketplace/eligibility?lat&lng&dropLat&dropLng` | Is Savour delivery available; distance/trip estimate; riders available |
| `GET marketplace/deliveries/:orderId` | Status, customerStatus, rider (first name, vehicle), verified ETA, fresh rider position, **customer delivery OTP**, tracking token |
| `POST marketplace/deliveries/:orderId/cancel` `{reason}` | Allowed until pickup; after pickup → 409 `CANNOT_CANCEL_AFTER_PICKUP`. Never touches payments |
| `POST marketplace/deliveries/:orderId/otp/refresh` | New OTP (resets attempts/expiry) |
| `GET merchant/deliveries[?active=false]` · `GET merchant/deliveries/:orderId` | Restaurant-scoped status, rider arrival, exceptions |
| `POST merchant/deliveries/:orderId/ready` | Food ready (unlocks pickup; wakes dispatch) |
| `POST merchant/deliveries/:orderId/request` | Release a task created with `autoDispatch:false` |
| `POST merchant/deliveries/:orderId/handover` | Confirm handover to rider |
| `POST merchant/deliveries/:orderId/escalate` `{note}` | Raise HIGH incident to ops |

Request body (v1):
```json
{ "eventId":"evt-123", "version":1, "marketplaceOrderId":"ord_123", "orderRef":"SVR-10234",
  "restaurant":{"id":"rest_9","name":"…","address":"…","lat":21.706,"lng":72.997,"notes":"…"},
  "dropoff":{"address":"…","area":"Maktampur","lat":21.715,"lng":73.005,"customerName":"…","customerPhone":"98xxxxxx","instructions":"…"},
  "readyAt":"ISO" , "preparationMinutes":10, "readyConfirmed":false,
  "payment":{"mode":"PREPAID|COD","codAmountPaise":0}, "customerDeliveryFeePaise":4000, "tipPaise":0, "itemCount":2, "priority":0, "autoDispatch":true }
```
Errors: `OUT_OF_SERVICE_AREA`, `DROPOFF_OUTSIDE_SERVICE_AREA`, `INVALID_CUSTOMER_PHONE`, `VALIDATION_ERROR`, `ORDER_RESTAURANT_MISMATCH`.

### Delivery → Marketplace events (transactional outbox)
POSTed to `MARKETPLACE_EVENT_URL`, signed `HMAC(secret, "<ts>.<body>")` (`MARKETPLACE_EVENT_SECRET` or the webhook secret), headers `x-savour-event-id`, `x-savour-event-version`,
`x-savour-timestamp`, `x-savour-signature`. **At-least-once, ordered per order**, exponential backoff, FAILED after 10 attempts (visible in Console → System). Dedupe on `eventId`.
Body: `{ eventId, topic, version:1, occurredAt, marketplaceOrderId, deliveryTaskId, deliveryStatus, customerStatus, data }`.
Topics: `delivery.accepted · rider_assigned · rider_released · rider_en_route · rider_arrived · ready_for_pickup · picked_up · out_for_delivery · completed · failed · cancelled · unassignable · exception`.
While `MARKETPLACE_EVENT_URL` is unset, events stay queued (nothing is lost; shown as “needs activation”).

## 2. Rider API  (`/api/rider/*`, `Authorization: Bearer <token>`)
Auth: `POST auth/request-otp {phone}` · `POST auth/verify-otp {phone,code,deviceLabel}` · `POST auth/logout` · `GET sessions` · `DELETE sessions/:id`
Profile/onboarding: `GET me` · `GET home` · `PUT profile` · `PUT bank` · `POST documents` (multipart `kind`,`file`) · `POST onboarding/submit {acceptTerms,locationConsent}` · `GET config`
Availability/GPS (approved only): `POST availability {status, location}` · `POST location {points:[{lat,lng,accuracy,speed,heading,battery,recordedAt}]}` (≤60/batch)
Offers: `GET offers/current` · `POST offers/:id/accept` · `POST offers/:id/reject {reason}` (expired → 410 `OFFER_EXPIRED`). Offers can contain at most two same-restaurant orders; accepting or rejecting always applies atomically to the complete batch. Offer views expose drop areas only, never customer details. `GET deliveries/active` returns each active batch task with the existing rider-safe address reveal rules.
Delivery: `GET deliveries/active` · `POST deliveries/:id/{start-pickup|arrive|pickup|start-delivery|complete|cancel|exception|fail|proof}` · `GET deliveries/:id/contact` (after pickup, audited)
 – action body: `{ location:{lat,lng,accuracy,recordedAt}, exception?:{code,note}, orderCode?, otp?, proofKey?, codCollectedPaise? }`
 – 422 `LOCATION_REQUIRED` / `TOO_FAR` (`details.exceptionAllowed`) → retry with `exception` (flagged + audited), 409 `RESTAURANT_NOT_READY`, 422 `ORDER_CODE_MISMATCH`, 422 `OTP_INVALID`, 429 `OTP_LOCKED`, 410 `OTP_EXPIRED`.
Earnings: `GET earnings` · `GET ledger` · `GET payouts` · `GET cash` (COD cash collected / handed over / still due) · `POST payouts/request` (`Idempotency-Key` supported)
Other: `GET notifications` · `POST notifications/read` · `GET|POST support/tickets` · `GET support/tickets/:id` · `POST support/tickets/:id/messages`
Realtime: `GET /api/rider/stream` (SSE, `Authorization` header, `Last-Event-ID`).

## 3. Admin API  (`/api/admin/*`, cookie `savour_admin`)
`auth/login|logout|me` · `dashboard` · `map` (`map.view`) · `system` · `riders[?q&status]` · `riders/:id` · `riders/:id/review {action,reason,serviceAreaId}` · `riders/:id/documents/:docId/(file|review)`
`deliveries[?status&q]` · `deliveries/:id` · `deliveries/:id/(eligible-riders|assign|redispatch|cancel|force-complete)` · `deliveries/intake` (audited manual intake, needs real Marketplace order id)
`analytics/delivery-efficiency` · `analytics/demand-forecast` · `analytics/rider-positioning` (`deliveries.read`; aggregate-only). Forecasts include sample count/confidence and withhold estimates with fewer than three matching days. Positioning is advisory; it does not move riders or expose individual location history.
`incidents` · `incidents/:id` · `finance/(summary|ledger|payouts|batches|cash|adjustments)` and `finance/payouts/:id/(approve|paid|failed|reconcile)`, `finance/cash/:riderId/reconcile` (positive `amountPaise` plus cash receipt `reference`), `finance/batches/:id/approve`, `finance/adjustments/:id/(approve|reject)`.

COD handovers are separate from rider earnings and bank payouts. Cash reconciliation records only amounts physically received, is idempotent by rider + receipt reference, rejects amounts above the rider's outstanding collected COD, and is audited.
`config` · `config/(dispatch|notifications|emergency)` (PUT) · `config/(areas|zones|compensation)` (POST/PUT) · `config/compensation/preview` · `support/tickets[/:id[/reply]]` · `audit`

Batching constraints: maximum two orders, same restaurant, at most 10 estimated added route minutes. A batch has one assignment/offer and rider decision; per-order delivery transitions remain separate. Dispatch score explanations are returned only to admins with delivery-management access.

## 4. Public
`GET /api/tracking/:token` – signed customer tracking (no OTP/phone/address). `GET /api/health`. `POST /api/internal/tick` (header `x-cron-secret`).
