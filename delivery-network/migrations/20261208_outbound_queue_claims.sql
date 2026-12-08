BEGIN;

ALTER TABLE public.outbound_events
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS claim_token uuid;

CREATE INDEX IF NOT EXISTS outbound_claim_idx
  ON public.outbound_events (status, next_attempt_at, claimed_at)
  WHERE status = 'PENDING';

COMMIT;