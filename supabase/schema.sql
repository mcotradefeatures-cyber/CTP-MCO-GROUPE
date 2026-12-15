-- ============================================================================
-- COMPTAGE MCO - SCHEMA SUPABASE COMPLET & NETTOYÉ
-- (OTP Mobile + Session unique par numéro + Admin exclusif + SMS MVola)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. TABLE UTILISATEURS & ABONNEMENTS (BASE ADMIN + SESSION UNIQUE)
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number text NOT NULL UNIQUE,
  company_name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  subscription_plan text NOT NULL DEFAULT 'pending' CHECK (subscription_plan IN ('pending', 'trial', 'monthly', 'yearly', 'unlimited')),
  subscription_status text NOT NULL DEFAULT 'pending_payment' CHECK (subscription_status IN ('inactive', 'pending_payment', 'active', 'expired', 'suspended')),
  subscription_start_at timestamptz,
  subscription_end_at timestamptz,
  active_session_id text,
  is_blacklisted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_phone_e164_mg CHECK (phone_number ~ '^\+261(32|33|34|37|38)[0-9]{7}$')
);

-- Mise à niveau idempotente + suppression des anciennes colonnes inutiles
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone_number text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS company_name text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'user';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS subscription_plan text NOT NULL DEFAULT 'pending';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'pending_payment';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS subscription_start_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS subscription_end_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS active_session_id text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_blacklisted boolean NOT NULL DEFAULT false;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.users DROP COLUMN IF EXISTS email;
ALTER TABLE public.users DROP COLUMN IF EXISTS password_hash;
ALTER TABLE public.users DROP COLUMN IF EXISTS is_verified;
ALTER TABLE public.users DROP COLUMN IF EXISTS verification_code;
ALTER TABLE public.users DROP COLUMN IF EXISTS subscription_end;
ALTER TABLE public.users DROP COLUMN IF EXISTS account_type;

-- Garantir les contraintes CHECK à jour si la table users existait déjà
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'admin'));

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_subscription_plan_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_subscription_plan_check CHECK (subscription_plan IN ('pending', 'trial', 'monthly', 'yearly', 'unlimited'));

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_subscription_status_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_subscription_status_check CHECK (subscription_status IN ('inactive', 'pending_payment', 'active', 'expired', 'suspended'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_number
  ON public.users(phone_number)
  WHERE phone_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_phone ON public.users(phone_number);
CREATE INDEX IF NOT EXISTS idx_users_status ON public.users(subscription_status);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(role);

-- Trigger de mise à jour automatique de updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 2. TABLE DES CODES OTP (VALIDATION PAR SMS)
CREATE TABLE IF NOT EXISTS public.otp_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS phone_number text;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS code_hash text;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS consumed_at timestamptz;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_otp_phone_created ON public.otp_codes(phone_number, created_at DESC);

-- 3. JOURNAL DES SMS DE PAIEMENT (MVOLA UNIQUEMENT) & ANTI-DOUBLON JOURNALIER
CREATE TABLE IF NOT EXISTS public.payment_sms_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_sms text NOT NULL,
  source text NOT NULL CHECK (source IN ('manual', 'webhook')),
  operator text NOT NULL DEFAULT 'unknown' CHECK (operator IN ('mvola', 'unknown')),
  sender_phone text,
  amount numeric,
  transaction_ref text,
  validation_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Indian/Antananarivo')::date,
  status text NOT NULL CHECK (status IN ('activated', 'ignored_unregistered', 'ignored_duplicate_day', 'ignored_invalid_sms')),
  status_reason text,
  matched_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Nettoyage idempotent si la table existait avec 'orange_money'
UPDATE public.payment_sms_logs
  SET operator = 'unknown'
  WHERE operator NOT IN ('mvola', 'unknown');

ALTER TABLE public.payment_sms_logs DROP CONSTRAINT IF EXISTS payment_sms_logs_operator_check;
ALTER TABLE public.payment_sms_logs
  ADD CONSTRAINT payment_sms_logs_operator_check CHECK (operator IN ('mvola', 'unknown'));

CREATE INDEX IF NOT EXISTS idx_sms_logs_created ON public.payment_sms_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_logs_phone_date ON public.payment_sms_logs(sender_phone, validation_date);

-- Garantie base de données : une seule activation automatique par numéro et par jour calendaire
CREATE UNIQUE INDEX IF NOT EXISTS uq_sms_activation_per_day
  ON public.payment_sms_logs(sender_phone, validation_date)
  WHERE status = 'activated' AND sender_phone IS NOT NULL;

-- 4. CONFIGURATION GLOBALE (TARIFS, DURÉES & MVOLA)
CREATE TABLE IF NOT EXISTS public.config (
  key text PRIMARY KEY,
  value text NOT NULL
);

DELETE FROM public.config
WHERE key IN ('orange_merchant', 'orange_ussd_template', 'personal_price', 'team_price');

INSERT INTO public.config (key, value) VALUES
  ('monthly_price', '2000'),
  ('yearly_price', '20000'),
  ('trial_days', '3'),
  ('monthly_days', '30'),
  ('yearly_days', '365'),
  ('mvola_merchant', '0347685594'),
  ('mvola_ussd_template', '#111*1*2*{merchant}*{amount}*1#')
ON CONFLICT (key) DO NOTHING;

-- 5. SYNCHRONISATION TEMPS RÉEL DES COMPTAGES
CREATE TABLE IF NOT EXISTS public.user_data (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 6. ADMINISTRATEUR EXCLUSIF (+261347685594 / 0347685594)
INSERT INTO public.users (
  phone_number,
  company_name,
  role,
  subscription_plan,
  subscription_status,
  subscription_start_at,
  subscription_end_at,
  is_blacklisted
)
VALUES (
  '+261347685594',
  'ADMIN MCO',
  'admin',
  'unlimited',
  'active',
  now(),
  NULL,
  false
)
ON CONFLICT (phone_number) DO UPDATE SET
  role = 'admin',
  subscription_plan = 'unlimited',
  subscription_status = 'active',
  subscription_end_at = NULL,
  is_blacklisted = false;

-- 7. SÉCURITÉ RLS (ROW LEVEL SECURITY)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_sms_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_data ENABLE ROW LEVEL SECURITY;

-- Lecture publique des tarifs uniquement
DROP POLICY IF EXISTS "Lecture publique de config" ON public.config;
CREATE POLICY "Lecture publique de config"
  ON public.config
  FOR SELECT
  TO anon, authenticated
  USING (key IN ('monthly_price', 'yearly_price'));

-- 8. PERMISSIONS POSTGRESQL (INDISPENSABLE POUR service_role / API SERVEUR)
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;

REVOKE ALL ON TABLE public.users FROM anon, authenticated;
REVOKE ALL ON TABLE public.otp_codes FROM anon, authenticated;
REVOKE ALL ON TABLE public.payment_sms_logs FROM anon, authenticated;
REVOKE ALL ON TABLE public.user_data FROM anon, authenticated;
REVOKE ALL ON TABLE public.config FROM anon, authenticated;

GRANT SELECT ON TABLE public.config TO anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE public.users TO postgres, service_role;
GRANT ALL PRIVILEGES ON TABLE public.otp_codes TO postgres, service_role;
GRANT ALL PRIVILEGES ON TABLE public.payment_sms_logs TO postgres, service_role;
GRANT ALL PRIVILEGES ON TABLE public.config TO postgres, service_role;
GRANT ALL PRIVILEGES ON TABLE public.user_data TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO postgres, service_role;
