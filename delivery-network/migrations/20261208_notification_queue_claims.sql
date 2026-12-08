BEGIN;

ALTER TABLE public.delivery_notifications
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS claim_token uuid;

CREATE INDEX IF NOT EXISTS delivery_notifications_claim_idx
  ON public.delivery_notifications (status, channel, next_attempt_at, claimed_at)
  WHERE status = 'PENDING' AND channel IN ('PUSH', 'SMS');

COMMIT;