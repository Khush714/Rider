# Savour Delivery Network

Production-oriented delivery logistics platform for Savour (Bharuch, Gujarat first; multi-city by design):
rider PWA and native Android shell, dispatch engine, GPS service, lifecycle, earnings ledger & payouts,
ops dashboard, and a signed integration contract for **Savour Marketplace** and **Savour Merchant**.

| Surface | URL / location |
|---|---|
| Rider app (installable PWA, mobile-first) | `/rider` |
| Native Android rider shell | `android/` — see [NATIVE_ANDROID](docs/NATIVE_ANDROID.md) |
| Operations console | `/admin` |
| Customer tracking link (signed, no PII/OTP) | `/track/<token>` |
| Marketplace/Merchant API (HMAC) | `/api/integration/*` |
| Rider API (bearer session) | `/api/rider/*` |
| Admin API (httpOnly cookie, RBAC) | `/api/admin/*` |
| Health | `/api/health` |

Docs: [ARCHITECTURE](docs/ARCHITECTURE.md) · [API](docs/API.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [PHASE 3 RIDER FEATURES](docs/PHASE3_RIDER_FEATURES.md) · [NATIVE ANDROID & PUSH](docs/NATIVE_ANDROID.md) · [RIDER COMPARISON](docs/RIDER_COMPARISON.md) · [PROGRESS & TEST RESULTS](docs/PROGRESS.md)

## Run

```bash
npm install
npx drizzle-kit push           # create schema (see docs/DEPLOYMENT.md for migration policy)
npm run build && npm start     # first admin is created from ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD
```

Tests (separate `app_test` database; the suite refuses to run elsewhere):

```bash
createdb app_test && npx drizzle-kit push --dialect=postgresql --schema=./src/db/schema.ts --url=postgresql://postgres:postgres@127.0.0.1:5432/app_test
npx vitest run
```

Send a real signed request as the Marketplace:

```bash
MARKETPLACE_WEBHOOK_SECRET=<secret> node scripts/send-delivery-request.mjs <orderId> http://localhost:3000
```

## Native Android & push

The Capacitor project lives in `android/`. It loads the live `/rider` UI from `CAPACITOR_SERVER_URL`,
adds FCM push registration and a foreground-location service, and reuses all existing rider APIs.
No APK/AAB was built or signed here because this machine has no JDK/Android SDK; see
[docs/NATIVE_ANDROID.md](docs/NATIVE_ANDROID.md) for setup and release steps.

## Honest status

Read **docs/PROGRESS.md -> "Not done / needs external activation"** before launch: real FCM credentials,
Android build/signing and device testing, SMS provider activation, Marketplace/Merchant code changes,
and payout provider integration remain external work.
