# Deployment, operations & activation guide

## Environments
Use three isolated environments (dev / staging / production), each with its own database, secrets and provider accounts.
`SAVOUR_ENV=production` hard-disables development OTP delivery.

## Environment variables
| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | ✔ | PostgreSQL 14+ (managed, PITR enabled) |
| `SESSION_PEPPER`, `DATA_ENCRYPTION_KEY`, `DELIVERY_OTP_SECRET`, `TRACKING_LINK_SECRET` | ✔ | ≥32 random bytes each (`openssl rand -hex 32`). **Rotating `DATA_ENCRYPTION_KEY` requires re-encryption; rotating `DELIVERY_OTP_SECRET` invalidates live OTPs** |
| `MARKETPLACE_WEBHOOK_SECRET`, `MERCHANT_API_SECRET` | ✔ | Shared with Marketplace / Merchant backends |
| `MARKETPLACE_EVENT_URL` (+ `MARKETPLACE_EVENT_SECRET`) | for events | Marketplace endpoint receiving delivery events |
| `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD` | first boot | Creates the first SUPER_ADMIN only when no admin exists; **remove after first login & change password** |
| `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_OTP_VAR`, `MSG91_NOTIFY_TEMPLATE_ID` | for real OTP | **External activation**: MSG91 account + DLT-registered sender/templates. Adapter is implemented but not exercised against live MSG91 |
| `ALLOW_DEV_OTP` | dev only | Returns OTP in API response when no SMS provider. Ignored if `SAVOUR_ENV=production` |
| `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` | for Android push | Firebase service-account credentials for the server-side FCM sender; keep the private key secret and configure the matching Android Firebase app |
| `PAYOUT_PROVIDER_URL`, `PAYOUT_PROVIDER_TOKEN` | optional | Provider-neutral payout bridge; HTTPS endpoint and bearer token. Without both, approved payouts use the audited manual bank-transfer/UTR flow |
| `ROUTING_API_URL` | recommended in production | HTTPS OSRM-compatible driving route endpoint; development falls back to the public OSRM demo service |
| `NAVIGATION_URL_TEMPLATE` | optional | HTTPS external navigation template with `{lat}`, `{lng}`, `{mode}` placeholders; Google Maps URL is the fallback |
| `STORAGE_DIR` | | Optional local-development storage directory; production uploads use a private Vercel Blob store |
| `BLOB_READ_WRITE_TOKEN` | production uploads | Vercel adds this when the private Blob store is connected to the project; keep it secret |
| `MAP_TILE_URL` | | Tile template for Leaflet. Default OSM is development-only (usage policy); use MapTiler/Stadia/Mapbox or Google Maps JS with a **referrer-restricted** key and billing alerts |
| `CRON_SECRET`, `DISABLE_EMBEDDED_WORKER` | | Vercel: call `POST /api/internal/tick` through an external scheduler. GitHub Actions runs this workflow every five minutes; use a dedicated worker service if sub-minute scheduling is required. |
| `TEST_DATABASE_URL` | tests | Must point at a database named `app_test` |
| `CAPACITOR_SERVER_URL` | native dev | Full rider URL loaded by the Android shell, e.g. `http://192.168.1.10:3000/rider`. Use HTTPS/public URL outside a trusted LAN |

Android push uses Firebase Cloud Messaging. The native app registers its FCM token at `POST /api/rider/push/token`; `worker.ts → processNotifications` sends queued PUSH notifications through `firebase-admin`. Without server credentials or a registered device token, notifications are explicitly marked `NOT_CONFIGURED`. See [NATIVE_ANDROID.md](NATIVE_ANDROID.md) for Firebase setup and Android configuration.

### Payout provider contract
Provider submission is admin-triggered and only available after a payout is approved. `PAYOUT_PROVIDER_URL` is the provider's payout collection endpoint: the app sends a `POST` with `Idempotency-Key: <payout UUID>` and `{ idempotencyKey, amountPaise, currency: "INR", accountHolder, accountNumber, ifsc }`. The provider must guarantee idempotency for that key. To check an ambiguous or asynchronous transfer, the app sends `GET <PAYOUT_PROVIDER_URL>/<payout UUID>`. Responses must be JSON `{ status: "PROCESSING" | "SUCCEEDED" | "FAILED", reference?: string, message?: string }`; `SUCCEEDED` requires a transfer reference of at least six characters. Only confirmed success writes the immutable payout ledger line. A timeout/invalid response leaves the payout reserved in `PROCESSING` for status check or same-key retry; it is never assumed paid. A failed transfer releases the reserve. Keep the token and bank data server-side, use a contracted provider endpoint, and test the provider contract in staging before enabling. Manual UTR confirmation remains available when the provider is not configured.

## Backend
Single Next.js service (`npm run build && npm start`) behind TLS (HTTPS required for geolocation, service worker and `Secure` cookies). Horizontally scalable: dispatch/worker use row locks (`FOR UPDATE SKIP LOCKED`), SSE reads from the DB.
Put a WAF/rate limiter (per-IP) in front; the in-process limiter is a second line. Health check: `GET /api/health`.

## Database migrations
* Development: `npx drizzle-kit push`. **Staging/production: generate reviewed SQL** (`npx drizzle-kit generate`), run in staging first, take a snapshot, apply with `psql`/`drizzle-kit migrate`. Never run `push --force` in production.
* The rider gap-release additive SQL is in `migrations/20261203_gap_schema.sql`. It was validated idempotently against `app_test`, not applied to Vercel production. Review/apply it to the production database before deploying this release.
* Phase 3 rider workflows are in `migrations/20261203_phase3_rider_features.sql`. Apply this additive migration in staging and production before deploying the matching code. Referral rewards default to disabled and campaigns require explicit finance/operations configuration; ledger rewards do not themselves transfer funds. See [PHASE3_RIDER_FEATURES.md](PHASE3_RIDER_FEATURES.md).
* Integrity triggers (append-only ledger/events/audit) are created idempotently by `ensureBaseline()` (`src/modules/config.ts`) – verify with `\d+ rider_earnings_ledger`.
* Policy: expand → backfill → contract. Destructive changes (drops, type narrowing) need a validated rollback script and a restore point. Rollback = restore snapshot or apply the paired down-SQL committed beside the migration.
* Baseline config seeded on first boot: Bharuch service area + 2 zones, default dispatch settings, **initial compensation rules (₹30 base, ₹7/km after 2 km, ₹15 dinner peak, ₹20 cancellation)** – these are placeholders for operations/finance to review before launch.

## Rider app delivery
**PWA:** `/rider` remains installable in Android Chrome and is the browser fallback. Active deliveries request in-app route geometry/next-maneuver guidance through `ROUTING_API_URL`; the external navigation link remains available as fallback. The public OSRM demo is development-only; production must configure and contractually approve a routing provider. Routes are guidance, not a safety guarantee.
**Native Android:** the Capacitor project in `android/` wraps the same rider UI, adds FCM registration and uses `@capgo/background-geolocation` for foreground-service location tracking. Set `CAPACITOR_SERVER_URL` to the reachable HTTPS rider URL (or a trusted local-network URL for development), configure Firebase as described in [NATIVE_ANDROID.md](NATIVE_ANDROID.md), then run `npm run android:sync`. Android SDK/JDK are required to build; a signed release also needs a keystore kept outside the repository. The native build and real-device behavior still require verification.

### Android background-location facts to plan for
* Android 10+ separates foreground/background permission; Android 11+ requires a settings round-trip for “Allow all the time”; Google Play requires a prominent in-app disclosure and a permission declaration.
* OEM battery managers (Xiaomi/Oppo/Vivo/Samsung) kill background services – onboarding must guide riders to disable battery optimisation. **Reliability is device-specific and must be measured on real low-end devices; it has not been tested here.**
* Browsers (PWA) may suspend GPS when the screen is off. Native foreground-service tracking is intended to address this, but screen-off reliability and OEM battery behavior must be measured on real devices.

## Monitoring & alerting
Structured JSON logs (no PII; request id; latency) → ship to Loki/Datadog/CloudWatch. Alert on: `dispatch.exhausted`, `outbound.delivery_failed`, 5xx rate, `worker.job_failed`, DB errors, stale-GPS riders, payout FAILED, admin login failures (all visible at Console → System). Add Sentry (or similar) via `instrumentation.ts` for exception tracking – DSN is an external activation.
Backups: managed PITR + daily snapshot; quarterly restore drill. GPS rows are bounded by the retention job.

## Production rollout checklist
1. Provision DB, secrets, TLS, tile provider key restrictions, MSG91 DLT templates. 2. Deploy staging; run `npx vitest run` against `app_test`; run the real-device matrix below. 3. Share secrets with Marketplace/Merchant; implement contract v1 there (see API.md); verify signatures end-to-end in staging. 4. Operations reviews zones, compensation, dispatch settings. 5. Create real admins, remove bootstrap env. 6. Configure and contract-test routing and, if desired, payout providers in staging; review actual pricing, bank-data handling and failure semantics. 7. Pilot with a small rider cohort in one zone, watch Console → System. 8. Expand.

## Rider safeguards and benefits
Onboarding includes a versioned safety quiz; KYC documents and final approval are still manually reviewed by operations, not automatically verified by an identity provider. The admin benefits registry is intentionally empty until Savour confirms real partner terms; it records rider requests and admin follow-up but does not issue insurance, credit, rentals, or other benefits. In-app support tickets carry active delivery context and are visible to operations, but they are not a 24/7 staffed emergency service. Configure the operations phone and emergency contacts, and direct riders to local emergency services for immediate danger.

## Real-device test plan (NOT yet executed)
Low-end Android (2–3 GB RAM) × Chrome PWA and native build: 1-hour tracking battery drain, screen-off tracking, airplane-mode buffering/flush, GPS-off recovery, app kill/restart state recovery, OTP SMS delivery, offer vibration/notification while backgrounded, map rendering on 3G.
