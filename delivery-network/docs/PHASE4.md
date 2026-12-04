# Phase 4: batching and dispatch intelligence

## Batch policy

`20261203_phase4_delivery_batching.sql` adds the assignment-to-task membership table, backfills existing assignment rows, and enforces a unique live owner per task, a two-task ceiling, and same-restaurant membership. Existing one-open-offer-per-rider and one-active-assignment-per-rider guards remain in place: a batch is represented by one assignment row, not multiple rider assignments.

Automatic dispatch may offer two due orders from the same restaurant if the estimated extra route time is at most 10 minutes. The estimate uses the configured average speed and circuity factor, the shared pickup point, and the shortest of the two delivery stop orders. Rider acceptance, rejection and offer expiry apply to the entire batch in one transaction. Each order keeps independent pickup/delivery states, customer OTP, compensation and Marketplace events.

Apply the additive migration using the normal reviewed database migration process. It has not been applied to production. No deployment, external credential update, or production data change is part of this phase.

## Dispatch scoring

Candidate scoring remains a deterministic weighted sum of pickup distance, workload, recent acceptance rate, idle time, and food-preparation alignment. The admin eligible-rider view returns the component values beside the total score; full internal score details are stored with assignment records. Rider/customer APIs do not include these internal scores.

## Forecasts and recommendations

`GET /api/admin/analytics/demand-forecast` averages same-IST-weekday/hour order counts over a 28-day lookback. It returns matching-day sample counts and confidence (`LOW`, `MEDIUM`, `HIGH`); fewer than three matching days returns a null estimate and `INSUFFICIENT_DATA`.

`GET /api/admin/analytics/rider-positioning` compares delivery volume in the previous three hours with available-rider counts by service area. It is an operations recommendation only; no rider is contacted, moved, or assigned. The endpoint does not read the GPS history table or return rider identifiers or individual locations.

`GET /api/admin/analytics/delivery-efficiency` returns seven-day aggregate completion, on-time, batching and pickup/delivery timing metrics. These APIs require `deliveries.read` and contain no individual rider location history.

## Validation

The focused unit coverage is in `tests/unit/core.test.ts`. The integration coverage in `tests/integration/flow.test.ts` exercises batch offer privacy, whole-batch rejection/acceptance, active-task grouping, and admin analytics. Integration tests use only the disposable `app_test` PostgreSQL database; the Phase 4 migration must be applied there before running them.
