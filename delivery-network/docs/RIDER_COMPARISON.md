# Savour rider app vs. Zomato Delivery Partner

**Basis:** public Zomato Delivery Partner Google Play listing, reviewed 2026-12-03. This is a
feature-gap comparison from public claims, not a hands-on review of Zomato's private app or
backend. Public claims and availability can change.

| Area | Zomato public listing | Savour today | Gap / next step |
|---|---|---|---|
| Work flexibility | Part-time/full-time work and flexible hours | Riders can go online, take a break, or go offline | Comparable basic availability controls; validate that dispatch and incentives support the promised shifts |
| Payouts | Daily/weekly payouts and instant withdrawal are advertised | Earnings ledger and payout requests exist; an admin records payout/UTR manually | Highest-priority product gap: integrate payout rails and publish payout timing/status |
| Earnings | Per-order earnings, daily income, monthly totals, bonuses and peak incentives are advertised | Today/week summaries and ledger exist; compensation and incentives need business sign-off | Finalize rate rules and expose a clear per-order breakdown, incentive progress and payout estimates |
| Onboarding | Aadhaar/PAN upload and short online training are advertised | Document upload, admin review and approval are implemented | Add verified KYC workflow and rider training/knowledge checks; no automatic onboarding claim today |
| Support and safety | 24/7 support, emergency help and live order assistance are advertised | Support tickets and SOS are implemented | Staff and operationalize round-the-clock live support; masked calling provider is not integrated |
| Vehicle access and cover | Bike/EV rental, accident/medical cover and doctor consultations are advertised | No rental, insurance or medical-benefits integration | Partner integrations and eligibility/claims flows are absent |
| Navigation and tracking | The listing positions the app for active delivery work at large scale | Live map, GPS tracking and external map navigation; native background tracking is integrated but not device-verified | Add reliable in-app turn-by-turn routing and validate background location across Android/OEM devices |
| Scale and order operations | Listing advertises availability across 500+ Indian cities | Savour is Bharuch-first; marketplace feed is not connected in this workspace; one active assignment per rider, with same-restaurant batches capped at two tasks | Connect production order sources, validate batching and operations, then expand city-by-city |

## Recommended priorities

1. Make rider earnings and payout timing predictable, then automate payout execution.
2. Provide live support and safety escalation coverage for active deliveries.
3. Complete KYC/training and verify the Android foreground-location/push experience on real devices.
4. Add an approved routing provider and real marketplace order feed before expanding beyond Bharuch.

## Source

- [Zomato Delivery Partner app listing (Google Play)](https://play.google.com/store/apps/details?id=com.zomato.delivery&hl=en_IN&gl=IN) — describes flexible work, daily/weekly payouts and instant withdrawal, onboarding with Aadhaar/PAN and training, vehicle rental, insurance/medical benefits, 24/7 support, and 500+ cities.
- Savour implementation status: [PROGRESS.md](PROGRESS.md), [DEPLOYMENT.md](DEPLOYMENT.md), and [NATIVE_ANDROID.md](NATIVE_ANDROID.md).
