# Savour Rider — local platform

This repo contains two things:

- **`delivery-network/`** — the Savour delivery platform from `rider.zip`: Next.js rider PWA, admin console, dispatch/lifecycle/finance modules, and a Postgres schema.
- **`src/`** — the original Expo/React Native rider client, kept as a legacy client. It talks to the platform through a compatibility API.

## Run it

The platform needs the local Postgres database `savour_delivery` on `127.0.0.1:5432`.

```powershell
npm run dev:api     # platform API + rider PWA on http://localhost:3000
npm run seed:demo   # approve the demo rider + create a demo offer
```

Then open:

- **Rider app (main UI):** http://localhost:3000/rider
- **Operations console:** http://localhost:3000/admin
- **API health:** http://localhost:3000/api/health

On a phone connected to the same Wi-Fi, use `http://<your-LAN-IP>:3000/rider` (the dev server prints the network URL).

### Demo login

| Field | Value |
|---|---|
| Mobile | `9876543210` |
| OTP | Tap the “Development mode” banner on the OTP screen |
| Admin | `admin@savour.local` / `SavourAdmin123!` |

`NEXT_PUBLIC_DEMO_GPS=21.7051,72.9959` in `delivery-network/.env.local` makes the rider PWA use the Bharuch service-area centre as its GPS, so “Go online” works from any location for the demo. Remove it to use real device GPS.

## Legacy Expo client (optional)

```powershell
npm run dev         # Expo on http://localhost:8081
```

`.env` points it at `http://127.0.0.1:3000/api/rider-compat`, a thin adapter over the platform's real rider modules. The same demo rider works, but its screens are the older, simpler design.

## Backend contract used by the legacy Expo client

POST /rider/auth/otp/request {phone} · POST /rider/auth/otp/verify {phone,code} -> {token}
POST /rider/auth/logout {all?} · GET /rider/me · POST /rider/availability {status} · POST /rider/location {points[]}
GET /rider/offers/current · POST /rider/offers/:id/accept|reject
GET /rider/deliveries/active · POST /rider/deliveries/:id/arrived|pickup|complete {otp}
POST /rider/deliveries/:id/otp/resend · POST /rider/deliveries/:id/not-ready {reason,note}
POST /rider/deliveries/:id/customer-unavailable {reason,note} · POST /rider/deliveries/:id/return-to-restaurant
POST /rider/deliveries/:id/problems {category,note} · POST /rider/deliveries/:id/cash-reconciliation {denominations,collectedPaise}
GET /rider/earnings/summary · GET /rider/support/tickets · POST /rider/support/tickets
GET /rider/support/tickets/:id · POST /rider/support/tickets/:id/messages · POST /rider/sos
GET /rider/profile · PATCH /rider/profile · GET /rider/documents · POST /rider/documents/upload-url
POST /rider/bank · GET /rider/bank · POST /rider/onboarding/submit

## Native Android and push

The Android app is a Capacitor shell around the main `/rider` PWA, with Firebase push
registration and foreground-service location tracking. See
`delivery-network/docs/NATIVE_ANDROID.md` for local sync, Firebase setup, and release steps.
The Android SDK/JDK and Firebase credentials are external prerequisites; the signed app and
live push delivery have not yet been verified.

## Rider safeguards and operations

The rider flow includes a versioned safety-training quiz, manually reviewed KYC, contextual
support tickets linked to active deliveries, and an admin-managed benefits/eligibility registry.
No benefit partners are assumed active until Savour enters verified terms. Active deliveries can
show route geometry and the next maneuver when an OSRM-compatible `ROUTING_API_URL` is configured;
external navigation remains the fallback.

Payouts support the existing manual bank-transfer/UTR workflow and an optional provider-neutral
bridge (`PAYOUT_PROVIDER_URL` + `PAYOUT_PROVIDER_TOKEN`). Provider sends are idempotent and only a
confirmed success writes a payout ledger entry. See `delivery-network/docs/DEPLOYMENT.md` for the
provider contract; no payout provider is configured by default.

## External integrations still needed for production

- SMS provider for real OTP delivery (local mode returns the code as `devCode`).
- FCM project credentials and real-device validation for push and background location.
- Contracted payout and routing providers, plus staging verification of their contracts.
- Real merchant/marketplace order feed. The demo uses manually seeded tasks.
