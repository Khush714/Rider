-- Additive replay ledger for the signed Marketplace->Rider admin bridge.
BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_integration_nonces (
  id bigserial PRIMARY KEY,
  nonce text NOT NULL,
  scope text NOT NULL,
  admin_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_integration_nonces_nonce_uidx
  ON public.admin_integration_nonces(nonce);

CREATE INDEX IF NOT EXISTS admin_integration_nonces_expires_idx
  ON public.admin_integration_nonces(expires_at);

COMMIT;
