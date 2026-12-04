# Progress log, test results & open items

## Phase log
| Phase | Status |
|---|---|
| 0 Inspect repo | ✅ Template only – no Marketplace/Merchant code present (see ARCHITECTURE §0) |
| 1–2 Architecture, schema | ✅ 30 tables, partial unique indexes, checks, append-only triggers |
| 3 Rider auth & onboarding | ✅ OTP, sessions, profile, encrypted bank, private documents, admin verify/approve |
| 4 Rider UI | ✅ PWA: splash, login, OTP, 4-step onboarding, status screens, home, offer, active delivery (all stages), exception, earnings, payouts, profile, support, notifications, settings |
| 5 Availability & GPS | ✅ Status machine, consent, geofenced go-online, buffered batch upload, stale detection, retention |
| 6–8 Dispatch, assignment, lifecycle | ✅ |
| 9–11 Marketplace, Merchant, tracking | ✅ Signed contract + outbox (**counterpart changes in those repos still needed**) |
| 12–13 Ledger & payouts | ✅ Immutable ledger, maker–checker, manual UTR fallback, and optional idempotent provider submission/status reconciliation |
| 14 Admin console | ✅ Overview + live map, deliveries, riders, incidents, finance, support, config, system/audit |
| 15–16 Notifications, exceptions | ✅ In-app realtime, SMS adapter, FCM sender/outbox, Android token registration; live FCM needs external credentials/device setup |
| 17–19 Security, tests, performance | ✅ / see below |
| 20 Deployment | ✅ docs; no CI/CD pipeline or IaC written |
| 21–25 Rider gap fixes and launch operations | ✅ Auth/KYC approval, online/offline, dispatch, accept/reject, pickup/delivery OTP, cancellation/reassignment; versioned training; route guidance; contextual support; benefits registry. KYC decisions are row-locked to prevent conflicting concurrent approvals. |
| 26 Rider incentives, safety, support, training and vehicle review | ✅ Configured milestone/referral ledger credits, attributed referral codes, location/task-linked ops SOS, support closure/reopen lifecycle, 30-day rider performance, lesson progress/admin visibility, and document-gated vehicle change review. Migration and activation notes: `docs/PHASE3_RIDER_FEATURES.md`. |
| 27 Batching and dispatch intelligence | ✅ Atomic same-restaurant batches (max 2, ≤10 added route minutes), score explanations, confidence-labelled demand forecasts, advisory aggregate rider positioning, and delivery-efficiency analytics. Migration and limits: `docs/PHASE4.md`. |

## Test results (executed)
Run: `npx vitest run` (unit + integration against the disposable `app_test` PostgreSQL database).
* **Unit** – dispatch eligibility/ranking/radius, state machine, compensation, proximity/geofence tolerance, geo, delivery OTP, crypto, phone normalisation, tracking-token tamper checks, and password hashing.
* **Integration / security / e2e through real HTTP handlers** – auth/session and onboarding/KYC gates; GPS validation/privacy; signed integrations; dispatch/lifecycle/concurrency; rider-data isolation; ledger/payout reconciliation; maker–checker/RBAC/CSRF; notifications and native push/location; training completion; provider payout idempotency/status confirmation; navigation parsing and provider-unavailable behavior; benefit enrollment, privacy and state transitions; delivery-linked support context.
* Latest validation: 96 tests passed against the isolated `app_test` database, including Phase 4 automatic batch offers, atomic accept/reject, rider-safe batch views, aggregate analytics, and the Phase 3 workflows. The Phase 3 and Phase 4 additive migrations were applied to `app_test` only; neither has been applied to production.

## Not done / needs external activation (honest list)
1. **Native Android release/device verification** is still pending. The Capacitor shell, push registration, FCM sender and foreground-location integration are implemented; this machine has no Android SDK/JDK, so no APK/AAB was compiled or signed. Real-device, battery and low-end Android tests are **not executed**. The PWA remains available as fallback.
2. **Marketplace & Merchant repos**: not present. They must implement contract v1 (API.md): sign requests, consume events, show tracking/OTP, call merchant endpoints. Cross-system E2E is therefore only proven against the contract, not their code.
3. **SMS (MSG91)** adapter written from provider docs, **not tested live**; needs DLT-approved templates. **Push** is implemented with Firebase Admin, but requires `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`, Android `google-services.json`, and real-device verification.
4. **Routing**: active delivery now requests OSRM-compatible route geometry and next-maneuver guidance; external navigation remains fallback. Configure a contracted HTTPS `ROUTING_API_URL` in production; the public OSRM endpoint is development-only. ETA figures remain estimates.
5. **Payout execution**: admin-triggered provider-neutral idempotent submission and status checking are implemented, but no provider URL/token is configured. Manual bank transfer/UTR confirmation remains supported. Do not mark a provider payout paid until a `SUCCEEDED` confirmation and reference are returned. COD cash settlement/reconciliation is not modelled beyond capturing collected amount.
6. **Rider readiness**: versioned safety training is implemented; KYC and onboarding approval remain manual, with no identity-verification provider. The benefits registry supports real program terms and request follow-up but no partner program has been supplied or activated.
7. **Support**: tickets can include an active delivery and show order context in the admin view. No staffing/SLA or 24/7 human response is provided; emergency contact configuration remains an operations responsibility.
8. **Relay (masked) calling** needs a telephony provider; riders currently get the customer number only after pickup (audited).
9. Document storage is local disk; use S3/GCS for multi-instance. No malware scanning of uploads.
10. Load/performance testing under real concurrency not executed; SSE uses DB polling (see ARCHITECTURE scale note).
11. CI/CD, IaC, Sentry DSN, backups are documented, not provisioned.
12. Batch routing uses an estimated route from configured speed/circuity; validate business performance and rider experience against real traffic before expanding the policy.
13. Initial compensation/dispatch numbers are placeholders for business sign-off.
14. The latest gap fixes and schema are local/test only. The existing Vercel deployment was not updated because its production database migration has not been generated, reviewed, and applied.

**Last run:** `npx vitest run` → 96 passed, 0 failed · `npm run typecheck` ✔ · `npm run build` ✔ · Phase 4 integration migration applied to disposable `app_test` only. Targeted ESLint reports two pre-existing `react-hooks/set-state-in-effect` errors in `AdminApp.tsx` (the polling hook and config editor), plus unused-disable warnings; no new module/test lint errors. Production database and deployment were not changed.

Targeted ESLint on changed app files still reports two existing `react-hooks/set-state-in-effect` errors in `src/components/admin/AdminApp.tsx` (the polling hook and config editor); it reports no errors in the new payout/routing/benefit modules or rider delivery UI.
