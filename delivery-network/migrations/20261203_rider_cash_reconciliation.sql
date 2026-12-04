BEGIN;

CREATE TABLE IF NOT EXISTS public.rider_cash_handovers (
  id bigserial PRIMARY KEY,
  rider_id uuid NOT NULL REFERENCES public.delivery_riders(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reference text NOT NULL,
  received_by uuid NOT NULL REFERENCES public.admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS rider_cash_handovers_reference_uidx
  ON public.rider_cash_handovers(rider_id, reference);
CREATE INDEX IF NOT EXISTS rider_cash_handovers_rider_idx
  ON public.rider_cash_handovers(rider_id, created_at);

COMMIT;
