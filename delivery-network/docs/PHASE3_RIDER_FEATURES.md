# Phase 3 rider features

The Phase 3 release adds configuration-backed delivery milestone campaigns and referral attribution. Admins must explicitly set reward amounts and campaign dates; the referral amount defaults to **zero (disabled)** and no campaign rates are seeded. Qualification creates an append-only internal earnings-ledger credit with a unique idempotency key and the normal earnings hold. This is not a payment-provider instruction and does not mean funds were transferred.

Riders can share their referral code from Earnings. A code is attributed only when a new rider account is first created at OTP verification. Referral credits are recorded for both riders only after the configured completed-delivery threshold is met. Re-authenticating an existing account cannot attach or change referral attribution.

The Help & Safety SOS control sends an idempotent alert to the operations queue. A fresh GPS fix and currently active delivery are attached when available. Only incident-management admins can view reported coordinates. SOS is an operations notification, not a call to emergency services, emergency dispatch, or a guaranteed response; the rider UI directs immediate-danger cases to local emergency services first.

Support tickets now allow the rider to confirm closure after an operations resolution; a rider reply reopens a non-closed ticket and creates an operations notification/audit record. Rider performance reports 30-day deliveries, offer acceptance, on-time rate and average delivery duration.

Training content remains versioned and is shown in onboarding; riders can record lesson review progress before taking the existing scored assessment. Admin rider details show the assessment result and reviewed-lesson count.

Approved riders request vehicle changes instead of editing verified details directly. For a motor vehicle, the rider submits the proposal, uploads fresh driving-licence and vehicle-RC files, and waits for each document to be verified before an authorized reviewer can approve the vehicle request. The prior approved vehicle remains active until approval. Vehicle-document uploads for approved riders are only accepted while a motor-vehicle change request is pending.

## Database rollout

Review and apply `migrations/20261203_phase3_rider_features.sql` to each target database before deploying this code. It is additive and idempotent. Validate it in staging first; do not apply it to production as part of this coding task. Incentive settings are stored in `delivery_configuration` (`rider_incentives`), while campaign and workflow state use the tables created by the migration.

## Admin setup

Use **Rider incentives** to configure an explicit referral amount/threshold and milestone campaigns. Pause campaigns when they should stop accruing eligibility. External payout-provider configuration is still separate and optional; recorded reward credits remain ledger liabilities until the existing payout workflow completes.

Use **Incidents → Rider SOS alerts** for operations acknowledgement and resolution notes. This queue does not provide staffing or an SLA. Vehicle request approval is available from the rider's admin detail after the newly submitted required vehicle documents are verified.
