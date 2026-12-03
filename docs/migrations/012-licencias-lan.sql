-- 012 · Registro de licencias offline para Precios al Día LAN
--
-- Precios al Día LAN opera 100 % offline en la red local del negocio (PGlite en
-- la Caja Principal) y valida licencias mediante firma criptográfica RSA-2048
-- (`base64(payload).base64(firma)`). Esta tabla guarda el historial de tokens
-- emitidos desde la Estación Maestra para llevar control comercial, vencimientos
-- y reenvío por WhatsApp / archivo .pdalic.
--
-- Acceso exclusivo vía service_role (Server Actions protegidas con requireAdmin).
-- Sin políticas para anon/authenticated.

BEGIN;

CREATE TABLE IF NOT EXISTS public.lan_licenses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL,
  lan_id         text,
  business_name  text NOT NULL,
  client_phone   text,
  plan           text NOT NULL DEFAULT 'monthly' CHECK (plan IN ('trial', 'monthly', 'permanent')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('trial', 'active', 'suspended')),
  max_cajas      integer NOT NULL DEFAULT 2 CHECK (max_cajas BETWEEN 1 AND 100),
  max_sedes      integer NOT NULL DEFAULT 1 CHECK (max_sedes BETWEEN 1 AND 50),
  perpetual      boolean NOT NULL DEFAULT false,
  expires_at     timestamptz,
  amount_usd     numeric(10, 2),
  notes          text,
  token          text NOT NULL,
  issued_by      text,
  issued_at      timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lan_licenses_business_name_len CHECK (char_length(btrim(business_name)) BETWEEN 2 AND 120),
  CONSTRAINT lan_licenses_lan_id_len CHECK (lan_id IS NULL OR char_length(lan_id) <= 80),
  CONSTRAINT lan_licenses_phone_len CHECK (client_phone IS NULL OR char_length(client_phone) <= 30),
  CONSTRAINT lan_licenses_notes_len CHECK (notes IS NULL OR char_length(notes) <= 1000),
  CONSTRAINT lan_licenses_amount_nonneg CHECK (amount_usd IS NULL OR amount_usd >= 0),
  CONSTRAINT lan_licenses_expiry_or_perpetual CHECK (perpetual = true OR expires_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS lan_licenses_account_id_idx
  ON public.lan_licenses (account_id, issued_at DESC);

CREATE INDEX IF NOT EXISTS lan_licenses_issued_at_idx
  ON public.lan_licenses (issued_at DESC);

ALTER TABLE public.lan_licenses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lan_licenses FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
-- BEGIN;
-- DROP TABLE IF EXISTS public.lan_licenses;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
