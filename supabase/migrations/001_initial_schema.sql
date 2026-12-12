-- ============================================================================
-- EARNFLOW — Complete Supabase PostgreSQL Schema, RLS Policies & Atomic Ledger
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. PROFILES
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_user_id BIGINT UNIQUE NOT NULL,
  first_name TEXT NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 100),
  username TEXT,
  country CHAR(2) NOT NULL DEFAULT 'US',
  language VARCHAR(16) NOT NULL DEFAULT 'en',
  referral_code VARCHAR(32) NOT NULL UNIQUE,
  referred_by_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'flagged')),
  verification_status TEXT NOT NULL DEFAULT 'telegram_verified' CHECK (verification_status IN ('unverified', 'telegram_verified', 'kyc_verified')),
  legal_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  legal_accepted_at TIMESTAMPTZ,
  device_fingerprint TEXT,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_profiles_tg_id ON public.profiles(telegram_user_id);
CREATE INDEX IF NOT EXISTS idx_profiles_country ON public.profiles(country);

-- 2. USER SETTINGS
CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  display_currency CHAR(3) NOT NULL DEFAULT 'USD',
  language VARCHAR(16) NOT NULL DEFAULT 'en',
  earnings_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  withdrawal_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. AD NETWORKS
CREATE TABLE IF NOT EXISTS public.ad_networks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'sandbox' CHECK (status IN ('active', 'sandbox', 'disabled', 'pending_verification')),
  supports_postback BOOLEAN NOT NULL DEFAULT TRUE,
  supports_incentivized_cash BOOLEAN NOT NULL DEFAULT TRUE,
  daily_user_cap INTEGER NOT NULL DEFAULT 25 CHECK (daily_user_cap >= 0),
  placement_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. CAMPAIGNS
CREATE TABLE IF NOT EXISTS public.campaigns (
  id TEXT PRIMARY KEY,
  network_id TEXT NOT NULL REFERENCES public.ad_networks(id),
  category TEXT NOT NULL CHECK (category IN ('rewarded_ad', 'cpa_offer', 'sponsored_task')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description TEXT NOT NULL,
  required_action TEXT NOT NULL,
  terms TEXT,
  eligible_countries TEXT[] NOT NULL DEFAULT ARRAY['US'],
  payout_usd_cents INTEGER NOT NULL CHECK (payout_usd_cents > 0),
  user_reward_usd_cents INTEGER NOT NULL CHECK (user_reward_usd_cents > 0 AND user_reward_usd_cents <= payout_usd_cents),
  estimated_minutes INTEGER NOT NULL DEFAULT 3,
  budget_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (budget_usd_cents >= 0),
  spent_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (spent_usd_cents >= 0),
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('active', 'paused', 'pending_review', 'rejected', 'completed')),
  advertiser_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_campaigns_status_cat ON public.campaigns(status, category);

-- 5. AD EVENTS
CREATE TABLE IF NOT EXISTS public.ad_events (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES public.campaigns(id),
  network_id TEXT NOT NULL REFERENCES public.ad_networks(id),
  placement_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('initiated', 'verified', 'rejected', 'duplicate')),
  reward_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (reward_usd_cents >= 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ad_events_user ON public.ad_events(user_id, created_at DESC);

-- 6. CONVERSIONS
CREATE TABLE IF NOT EXISTS public.conversions (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES public.campaigns(id),
  network_id TEXT NOT NULL REFERENCES public.ad_networks(id),
  click_reference TEXT NOT NULL UNIQUE,
  gross_usd_cents INTEGER NOT NULL CHECK (gross_usd_cents > 0),
  user_reward_usd_cents INTEGER NOT NULL CHECK (user_reward_usd_cents >= 0 AND user_reward_usd_cents <= gross_usd_cents),
  platform_fee_usd_cents INTEGER NOT NULL CHECK (platform_fee_usd_cents >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversions_user_status ON public.conversions(user_id, status);

-- 7. WALLET ACCOUNTS
CREATE TABLE IF NOT EXISTS public.wallet_accounts (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  pending_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (pending_usd_cents >= 0),
  available_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (available_usd_cents >= 0),
  paid_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (paid_usd_cents >= 0),
  lifetime_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_usd_cents >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. WALLET TRANSACTIONS (Immutable Ledger)
CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL CHECK (tx_type IN (
    'reward_pending', 'reward_approved', 'reward_rejected', 'reward_reversed',
    'referral_commission', 'withdrawal_reserved', 'withdrawal_released', 'withdrawal_paid'
  )),
  amount_usd_cents BIGINT NOT NULL CHECK (amount_usd_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'reversed', 'failed')),
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON public.wallet_transactions(user_id, created_at DESC);

-- 9. REFERRALS
CREATE TABLE IF NOT EXISTS public.referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  referred_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  referral_code VARCHAR(32) NOT NULL,
  qualified BOOLEAN NOT NULL DEFAULT FALSE,
  commission_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00 CHECK (commission_rate_pct BETWEEN 0 AND 50),
  total_earned_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_earned_usd_cents >= 0),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '90 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_no_self_referral CHECK (referrer_id <> referred_id)
);

-- 10. REFERRAL REWARDS
CREATE TABLE IF NOT EXISTS public.referral_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id UUID NOT NULL REFERENCES public.referrals(id) ON DELETE CASCADE,
  referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  referred_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversion_id TEXT NOT NULL UNIQUE REFERENCES public.conversions(id),
  amount_usd_cents BIGINT NOT NULL CHECK (amount_usd_cents > 0),
  status TEXT NOT NULL DEFAULT 'credited' CHECK (status IN ('credited', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 11. WITHDRAWAL METHODS
CREATE TABLE IF NOT EXISTS public.withdrawal_methods (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_key TEXT NOT NULL UNIQUE,
  countries TEXT[] NOT NULL,
  min_usd_cents INTEGER NOT NULL DEFAULT 500 CHECK (min_usd_cents >= 100),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  approval_note TEXT
);

-- 12. WITHDRAWAL REQUESTS
CREATE TABLE IF NOT EXISTS public.withdrawal_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  method_id TEXT NOT NULL REFERENCES public.withdrawal_methods(id),
  amount_usd_cents BIGINT NOT NULL CHECK (amount_usd_cents >= 500),
  payout_details TEXT NOT NULL,
  country CHAR(2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'under_review', 'approved', 'processing', 'paid', 'failed', 'cancelled')),
  admin_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON public.withdrawal_requests(user_id, created_at DESC);

-- 13. PAYOUT RECORDS
CREATE TABLE IF NOT EXISTS public.payout_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  withdrawal_id UUID NOT NULL UNIQUE REFERENCES public.withdrawal_requests(id),
  user_id UUID NOT NULL REFERENCES public.profiles(id),
  provider_key TEXT NOT NULL,
  provider_reference TEXT NOT NULL UNIQUE,
  amount_usd_cents BIGINT NOT NULL CHECK (amount_usd_cents >= 500),
  status TEXT NOT NULL CHECK (status IN ('paid', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 14. FRAUD FLAGS
CREATE TABLE IF NOT EXISTS public.fraud_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 15. ADMIN USERS
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'finance_admin', 'fraud_analyst', 'moderator')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 16. ADMIN AUDIT LOGS (Immutable)
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES public.admin_users(user_id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 17. SUPPORT TICKETS
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('withdrawal', 'conversion_dispute', 'account', 'general')),
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  admin_reply TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_networks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fraud_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_users WHERE user_id = auth.uid());
$$;

DROP POLICY IF EXISTS "profiles_owner_read" ON public.profiles;
CREATE POLICY "profiles_owner_read" ON public.profiles FOR SELECT USING (id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "settings_owner_rw" ON public.user_settings;
CREATE POLICY "settings_owner_rw" ON public.user_settings FOR ALL USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "ad_networks_read" ON public.ad_networks;
CREATE POLICY "ad_networks_read" ON public.ad_networks FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "campaigns_read" ON public.campaigns;
CREATE POLICY "campaigns_read" ON public.campaigns FOR SELECT USING (status = 'active' OR public.is_admin());

DROP POLICY IF EXISTS "ad_events_owner_read" ON public.ad_events;
CREATE POLICY "ad_events_owner_read" ON public.ad_events FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "conversions_owner_read" ON public.conversions;
CREATE POLICY "conversions_owner_read" ON public.conversions FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "wallets_owner_read" ON public.wallet_accounts;
CREATE POLICY "wallets_owner_read" ON public.wallet_accounts FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "wallet_tx_owner_read" ON public.wallet_transactions;
CREATE POLICY "wallet_tx_owner_read" ON public.wallet_transactions FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "referrals_owner_read" ON public.referrals;
CREATE POLICY "referrals_owner_read" ON public.referrals FOR SELECT USING (referrer_id = auth.uid() OR referred_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "ref_rewards_owner_read" ON public.referral_rewards;
CREATE POLICY "ref_rewards_owner_read" ON public.referral_rewards FOR SELECT USING (referrer_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "wd_methods_read" ON public.withdrawal_methods;
CREATE POLICY "wd_methods_read" ON public.withdrawal_methods FOR SELECT USING (enabled = TRUE OR public.is_admin());

DROP POLICY IF EXISTS "withdrawals_owner_read" ON public.withdrawal_requests;
CREATE POLICY "withdrawals_owner_read" ON public.withdrawal_requests FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "payout_records_owner_read" ON public.payout_records;
CREATE POLICY "payout_records_owner_read" ON public.payout_records FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "fraud_flags_admin_only" ON public.fraud_flags;
CREATE POLICY "fraud_flags_admin_only" ON public.fraud_flags FOR ALL USING (public.is_admin());

DROP POLICY IF EXISTS "admin_users_admin_only" ON public.admin_users;
CREATE POLICY "admin_users_admin_only" ON public.admin_users FOR ALL USING (public.is_admin());

DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.admin_audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.admin_audit_logs FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "tickets_owner_read" ON public.support_tickets;
CREATE POLICY "tickets_owner_read" ON public.support_tickets FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "tickets_owner_insert" ON public.support_tickets;
CREATE POLICY "tickets_owner_insert" ON public.support_tickets FOR INSERT WITH CHECK (user_id = auth.uid());

-- ============================================================================
-- ATOMIC SERVER-SIDE LEDGER & REFERRAL FUNCTIONS (SECURITY DEFINER)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.credit_pending_reward(
  p_user_id UUID,
  p_amount_cents BIGINT,
  p_reference TEXT,
  p_idempotency_key TEXT,
  p_source TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_tx_id UUID;
BEGIN
  IF p_amount_cents <= 0 THEN RAISE EXCEPTION 'Amount must be positive'; END IF;
  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (p_reference, p_idempotency_key, p_user_id, 'reward_pending', p_amount_cents, 'pending', p_source)
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_tx_id;

  IF v_tx_id IS NULL THEN
    SELECT id INTO v_tx_id FROM public.wallet_transactions WHERE idempotency_key = p_idempotency_key;
    RETURN v_tx_id;
  END IF;

  UPDATE public.wallet_accounts
  SET pending_usd_cents = pending_usd_cents + p_amount_cents,
      lifetime_usd_cents = lifetime_usd_cents + p_amount_cents,
      updated_at = now()
  WHERE user_id = p_user_id;
  RETURN v_tx_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_reward(
  p_conversion_id TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_conv public.conversions%ROWTYPE;
BEGIN
  SELECT * INTO v_conv FROM public.conversions WHERE id = p_conversion_id FOR UPDATE;
  IF NOT FOUND OR v_conv.status <> 'pending' THEN RETURN; END IF;

  UPDATE public.conversions SET status = 'approved', updated_at = now() WHERE id = p_conversion_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (v_conv.click_reference, 'appr_' || p_conversion_id, v_conv.user_id, 'reward_approved', v_conv.user_reward_usd_cents, 'completed', 'Approved: ' || v_conv.campaign_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.wallet_accounts
  SET pending_usd_cents = pending_usd_cents - v_conv.user_reward_usd_cents,
      available_usd_cents = available_usd_cents + v_conv.user_reward_usd_cents,
      updated_at = now()
  WHERE user_id = v_conv.user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_reward(
  p_conversion_id TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_conv public.conversions%ROWTYPE;
BEGIN
  SELECT * INTO v_conv FROM public.conversions WHERE id = p_conversion_id FOR UPDATE;
  IF NOT FOUND OR v_conv.status <> 'pending' THEN RETURN; END IF;

  UPDATE public.conversions SET status = 'rejected', updated_at = now() WHERE id = p_conversion_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (v_conv.click_reference, 'rej_' || p_conversion_id, v_conv.user_id, 'reward_rejected', v_conv.user_reward_usd_cents, 'failed', 'Rejected: ' || v_conv.campaign_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.wallet_accounts
  SET pending_usd_cents = GREATEST(0, pending_usd_cents - v_conv.user_reward_usd_cents),
      lifetime_usd_cents = GREATEST(0, lifetime_usd_cents - v_conv.user_reward_usd_cents),
      updated_at = now()
  WHERE user_id = v_conv.user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_reward(
  p_conversion_id TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_conv public.conversions%ROWTYPE;
BEGIN
  SELECT * INTO v_conv FROM public.conversions WHERE id = p_conversion_id FOR UPDATE;
  IF NOT FOUND OR v_conv.status <> 'approved' THEN RETURN; END IF;

  UPDATE public.conversions SET status = 'reversed', updated_at = now() WHERE id = p_conversion_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (v_conv.click_reference, 'rev_' || p_conversion_id, v_conv.user_id, 'reward_reversed', v_conv.user_reward_usd_cents, 'reversed', 'Reversed: ' || v_conv.campaign_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.wallet_accounts
  SET available_usd_cents = GREATEST(0, available_usd_cents - v_conv.user_reward_usd_cents),
      lifetime_usd_cents = GREATEST(0, lifetime_usd_cents - v_conv.user_reward_usd_cents),
      updated_at = now()
  WHERE user_id = v_conv.user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.credit_referral_commission(
  p_conversion_id TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_conv public.conversions%ROWTYPE;
  v_ref public.referrals%ROWTYPE;
  v_comm BIGINT;
BEGIN
  SELECT * INTO v_conv FROM public.conversions WHERE id = p_conversion_id;
  IF NOT FOUND OR v_conv.status <> 'approved' THEN RETURN; END IF;

  SELECT * INTO v_ref FROM public.referrals WHERE referred_id = v_conv.user_id AND expires_at >= now() FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  v_comm := FLOOR((v_conv.platform_fee_usd_cents * v_ref.commission_rate_pct) / 100);
  IF v_comm <= 0 THEN RETURN; END IF;

  INSERT INTO public.referral_rewards(referral_id, referrer_id, referred_id, conversion_id, amount_usd_cents)
  VALUES (v_ref.id, v_ref.referrer_id, v_conv.user_id, p_conversion_id, v_comm)
  ON CONFLICT (conversion_id) DO NOTHING;

  UPDATE public.referrals
  SET qualified = TRUE, total_earned_usd_cents = total_earned_usd_cents + v_comm
  WHERE id = v_ref.id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (p_conversion_id, 'refcomm_' || p_conversion_id, v_ref.referrer_id, 'referral_commission', v_comm, 'completed', 'Referral net commission')
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.wallet_accounts
  SET available_usd_cents = available_usd_cents + v_comm,
      lifetime_usd_cents = lifetime_usd_cents + v_comm,
      updated_at = now()
  WHERE user_id = v_ref.referrer_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_withdrawal_funds(
  p_user_id UUID,
  p_method_id TEXT,
  p_amount_cents BIGINT,
  p_payout_details TEXT,
  p_country CHAR(2)
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_wallet public.wallet_accounts%ROWTYPE;
  v_wdr_id UUID;
BEGIN
  SELECT * INTO v_wallet FROM public.wallet_accounts WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_wallet.available_usd_cents < p_amount_cents THEN
    RAISE EXCEPTION 'Insufficient available balance';
  END IF;

  INSERT INTO public.withdrawal_requests(user_id, method_id, amount_usd_cents, payout_details, country, status)
  VALUES (p_user_id, p_method_id, p_amount_cents, p_payout_details, p_country, 'pending')
  RETURNING id INTO v_wdr_id;

  UPDATE public.wallet_accounts
  SET available_usd_cents = available_usd_cents - p_amount_cents, updated_at = now()
  WHERE user_id = p_user_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (v_wdr_id::TEXT, 'wdr_res_' || v_wdr_id::TEXT, p_user_id, 'withdrawal_reserved', p_amount_cents, 'completed', 'Withdrawal Reserved');

  RETURN v_wdr_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_failed_withdrawal_funds(
  p_withdrawal_id UUID,
  p_next_status TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_wdr public.withdrawal_requests%ROWTYPE;
BEGIN
  IF p_next_status NOT IN ('failed', 'cancelled') THEN RAISE EXCEPTION 'Invalid release status'; END IF;
  SELECT * INTO v_wdr FROM public.withdrawal_requests WHERE id = p_withdrawal_id FOR UPDATE;
  IF NOT FOUND OR v_wdr.status IN ('paid', 'failed', 'cancelled') THEN RETURN; END IF;

  UPDATE public.withdrawal_requests SET status = p_next_status, updated_at = now() WHERE id = p_withdrawal_id;

  UPDATE public.wallet_accounts
  SET available_usd_cents = available_usd_cents + v_wdr.amount_usd_cents, updated_at = now()
  WHERE user_id = v_wdr.user_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (p_withdrawal_id::TEXT, 'wdr_rel_' || p_withdrawal_id::TEXT, v_wdr.user_id, 'withdrawal_released', v_wdr.amount_usd_cents, 'completed', 'Withdrawal Funds Released')
  ON CONFLICT (idempotency_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_payment(
  p_withdrawal_id UUID,
  p_provider_key TEXT,
  p_provider_ref TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_wdr public.withdrawal_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_wdr FROM public.withdrawal_requests WHERE id = p_withdrawal_id FOR UPDATE;
  IF NOT FOUND OR v_wdr.status = 'paid' THEN RETURN; END IF;

  UPDATE public.withdrawal_requests SET status = 'paid', updated_at = now() WHERE id = p_withdrawal_id;

  INSERT INTO public.payout_records(withdrawal_id, user_id, provider_key, provider_reference, amount_usd_cents, status)
  VALUES (p_withdrawal_id, v_wdr.user_id, p_provider_key, p_provider_ref, v_wdr.amount_usd_cents, 'paid')
  ON CONFLICT (withdrawal_id) DO NOTHING;

  UPDATE public.wallet_accounts
  SET paid_usd_cents = paid_usd_cents + v_wdr.amount_usd_cents, updated_at = now()
  WHERE user_id = v_wdr.user_id;

  INSERT INTO public.wallet_transactions(reference, idempotency_key, user_id, tx_type, amount_usd_cents, status, source)
  VALUES (p_provider_ref, 'wdr_paid_' || p_withdrawal_id::TEXT, v_wdr.user_id, 'withdrawal_paid', v_wdr.amount_usd_cents, 'completed', 'Payout Confirmed')
  ON CONFLICT (idempotency_key) DO NOTHING;
END;
$$;
