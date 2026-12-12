-- EarnFlow Revenue Withdrawals & Profile Firebase UID Bridge + RLS Hardening
-- Run after 001_initial_schema.sql, 002_adsgram_bot_rewards.sql, and 003_revenue_50_50_system.sql

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS firebase_uid TEXT UNIQUE;

ALTER TABLE public.profiles
  ALTER COLUMN telegram_user_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.revenue_withdrawals (
  withdrawal_id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  amount_usd_cents INTEGER NOT NULL CHECK (amount_usd_cents >= 100),
  method_name TEXT NOT NULL,
  payout_details TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'US',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'paid', 'failed')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revenue_withdrawals_tgid ON public.revenue_withdrawals(telegram_user_id, created_at DESC);

ALTER TABLE public.revenue_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revenue_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revenue_user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revenue_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revenue_withdrawals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "revenue_config_admin_all" ON public.revenue_config;
CREATE POLICY "revenue_config_admin_all" ON public.revenue_config FOR ALL USING (public.is_admin());

DROP POLICY IF EXISTS "revenue_ledger_admin_read" ON public.revenue_ledger;
CREATE POLICY "revenue_ledger_admin_read" ON public.revenue_ledger FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "revenue_accounts_admin_read" ON public.revenue_user_accounts;
CREATE POLICY "revenue_accounts_admin_read" ON public.revenue_user_accounts FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "revenue_adjustments_admin_read" ON public.revenue_adjustments;
CREATE POLICY "revenue_adjustments_admin_read" ON public.revenue_adjustments FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "revenue_withdrawals_admin_read" ON public.revenue_withdrawals;
CREATE POLICY "revenue_withdrawals_admin_read" ON public.revenue_withdrawals FOR SELECT USING (public.is_admin());

-- Refresh PostgREST schema cache so newly created tables are immediately visible
NOTIFY pgrst, 'reload schema';
