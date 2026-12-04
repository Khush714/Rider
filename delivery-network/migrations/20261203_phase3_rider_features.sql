-- Phase 3 rider workflows. Additive and safe to apply more than once.
BEGIN;

ALTER TABLE public.rider_support_tickets
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS tickets_idempotency_unique
  ON public.rider_support_tickets(idempotency_key);
ALTER TABLE public.rider_support_messages
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS request_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS support_messages_idempotency_unique
  ON public.rider_support_messages(idempotency_key);

CREATE TABLE IF NOT EXISTS public.rider_training_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id) ON DELETE CASCADE,
  version text NOT NULL,
  lesson_id text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_training_progress_unique UNIQUE (rider_id, version, lesson_id)
);
CREATE INDEX IF NOT EXISTS rider_training_progress_rider_idx
  ON public.rider_training_progress(rider_id, version);

CREATE TABLE IF NOT EXISTS public.rider_sos_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id),
  task_id uuid REFERENCES public.delivery_tasks(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  lat double precision,
  lng double precision,
  accuracy_m double precision,
  location_recorded_at timestamptz,
  idempotency_key text NOT NULL,
  resolution text,
  resolved_by uuid REFERENCES public.admin_users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_sos_idempotency_unique UNIQUE (rider_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS rider_sos_status_idx ON public.rider_sos_alerts(status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS rider_sos_one_open_unique
  ON public.rider_sos_alerts(rider_id) WHERE status IN ('OPEN','ACKNOWLEDGED');

CREATE TABLE IF NOT EXISTS public.rider_incentive_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL,
  delivery_target integer NOT NULL CHECK (delivery_target > 0),
  reward_paise integer NOT NULL CHECK (reward_paise > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  active boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.admin_users(id),
  idempotency_key text,
  request_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rider_incentive_campaigns
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS request_hash text;
CREATE INDEX IF NOT EXISTS rider_incentive_campaigns_active_idx
  ON public.rider_incentive_campaigns(active, starts_at, ends_at);
CREATE UNIQUE INDEX IF NOT EXISTS rider_incentive_campaigns_idempotency_unique
  ON public.rider_incentive_campaigns(idempotency_key);

CREATE TABLE IF NOT EXISTS public.rider_referral_codes (
  rider_id uuid PRIMARY KEY REFERENCES public.delivery_riders(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.rider_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES public.delivery_riders(id),
  referred_rider_id uuid NOT NULL UNIQUE REFERENCES public.delivery_riders(id),
  code text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','REWARDED')),
  qualified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rider_referrals_referrer_idx
  ON public.rider_referrals(referrer_id, created_at);

CREATE TABLE IF NOT EXISTS public.rider_vehicle_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id) ON DELETE CASCADE,
  vehicle_type text NOT NULL,
  vehicle_registration text,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  reason text,
  reviewed_by uuid REFERENCES public.admin_users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rider_vehicle_change_pending_unique
  ON public.rider_vehicle_change_requests(rider_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS rider_vehicle_change_rider_idx
  ON public.rider_vehicle_change_requests(rider_id, created_at);

COMMIT;
