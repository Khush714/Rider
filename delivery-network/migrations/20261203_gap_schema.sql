-- Additive rider gap-release schema. Safe to re-run; no existing rows are deleted.
BEGIN;

ALTER TABLE public.delivery_riders
  ADD COLUMN IF NOT EXISTS training_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS training_version text,
  ADD COLUMN IF NOT EXISTS training_score integer;

ALTER TABLE public.rider_payouts
  ADD COLUMN IF NOT EXISTS provider_reference text,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_attempted_at timestamptz;

CREATE TABLE IF NOT EXISTS public.rider_benefit_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL,
  provider_name text,
  description text NOT NULL,
  eligibility text NOT NULL,
  contact_url text,
  contact_phone text,
  status text NOT NULL DEFAULT 'ACTIVE',
  created_by uuid REFERENCES public.admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_benefits_kind_chk CHECK (kind IN ('INSURANCE','VEHICLE_RENTAL','MEDICAL','OTHER')),
  CONSTRAINT rider_benefits_status_chk CHECK (status IN ('ACTIVE','PAUSED','CLOSED'))
);

CREATE INDEX IF NOT EXISTS rider_benefits_status_idx
  ON public.rider_benefit_programs(status);

CREATE TABLE IF NOT EXISTS public.rider_benefit_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id) ON DELETE CASCADE,
  benefit_id uuid NOT NULL REFERENCES public.rider_benefit_programs(id),
  status text NOT NULL DEFAULT 'REQUESTED',
  rider_note text,
  admin_note text,
  decided_by uuid REFERENCES public.admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_benefit_enrollments_status_chk CHECK (status IN ('REQUESTED','CONTACTED','ENROLLED','DECLINED','CLOSED'))
);

CREATE INDEX IF NOT EXISTS rider_benefit_enrollments_rider_idx
  ON public.rider_benefit_enrollments(rider_id, created_at);
CREATE INDEX IF NOT EXISTS rider_benefit_enrollments_status_idx
  ON public.rider_benefit_enrollments(status, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS rider_benefit_enrollments_open_unique
  ON public.rider_benefit_enrollments(rider_id, benefit_id)
  WHERE status IN ('REQUESTED','CONTACTED','ENROLLED');

CREATE TABLE IF NOT EXISTS public.rider_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  platform text NOT NULL,
  device_label text,
  session_id uuid REFERENCES public.rider_sessions(id) ON DELETE SET NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  failure_count integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rider_push_tokens_rider_idx
  ON public.rider_push_tokens(rider_id);
CREATE INDEX IF NOT EXISTS rider_push_tokens_session_idx
  ON public.rider_push_tokens(session_id);

COMMIT;
