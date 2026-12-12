-- EarnFlow Advertising Revenue Management & 50/50 Payment System
-- Independent accounting for AdsGram and Adsun with 6-state lifecycle & atomic reversals

CREATE TABLE IF NOT EXISTS public.revenue_config (
  id TEXT PRIMARY KEY DEFAULT 'global',
  user_share_pct INTEGER NOT NULL DEFAULT 50 CHECK (user_share_pct BETWEEN 10 AND 90),
  platform_share_pct INTEGER NOT NULL DEFAULT 50 CHECK (platform_share_pct BETWEEN 10 AND 90),
  min_withdrawal_usd_cents INTEGER NOT NULL DEFAULT 500 CHECK (min_withdrawal_usd_cents >= 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.revenue_config (id, user_share_pct, platform_share_pct, min_withdrawal_usd_cents)
VALUES ('global', 50, 50, 500)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.revenue_ledger (
  transaction_id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('adsgram', 'adsun')),
  telegram_user_id TEXT NOT NULL,
  firebase_uid TEXT,
  ad_reference_id TEXT NOT NULL,
  campaign_id TEXT,
  pending_estimated_user_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (pending_estimated_user_usd_cents >= 0),
  gross_revenue_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (gross_revenue_usd_cents >= 0),
  fees_adjustments_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (fees_adjustments_usd_cents >= 0),
  net_approved_revenue_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (net_approved_revenue_usd_cents >= 0),
  user_share_pct_applied INTEGER NOT NULL DEFAULT 50,
  user_allocation_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (user_allocation_usd_cents >= 0),
  earnflow_allocation_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (earnflow_allocation_usd_cents >= 0),
  documented_adjustment_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (documented_adjustment_usd_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'VERIFIED', 'APPROVED', 'SETTLED', 'REJECTED', 'REVERSED')),
  rejection_or_reversal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ,
  approval_timestamp TIMESTAMPTZ,
  settlement_timestamp TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  UNIQUE (platform, ad_reference_id)
);

CREATE INDEX IF NOT EXISTS idx_revenue_ledger_platform_status ON public.revenue_ledger(platform, status);
CREATE INDEX IF NOT EXISTS idx_revenue_ledger_tgid ON public.revenue_ledger(telegram_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.revenue_user_accounts (
  telegram_user_id TEXT PRIMARY KEY,
  pending_rewards_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (pending_rewards_usd_cents >= 0),
  approved_rewards_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (approved_rewards_usd_cents >= 0),
  available_withdrawal_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (available_withdrawal_usd_cents >= 0),
  total_lifetime_earnings_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_lifetime_earnings_usd_cents >= 0),
  total_withdrawn_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_withdrawn_usd_cents >= 0),
  rejected_rewards_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (rejected_rewards_usd_cents >= 0),
  reversed_adjustments_due_usd_cents INTEGER NOT NULL DEFAULT 0 CHECK (reversed_adjustments_due_usd_cents >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.revenue_adjustments (
  adjustment_id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES public.revenue_ledger(transaction_id),
  telegram_user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('adsgram', 'adsun')),
  original_user_allocation_usd_cents INTEGER NOT NULL,
  recovered_from_available_usd_cents INTEGER NOT NULL,
  documented_shortfall_due_usd_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Atomic approval function enforcing VERIFIED -> APPROVED and net 50/50 split
CREATE OR REPLACE FUNCTION public.approve_ad_revenue(
  p_transaction_id TEXT,
  p_gross_cents INTEGER,
  p_fees_cents INTEGER DEFAULT 0
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_entry public.revenue_ledger%ROWTYPE;
  v_share_pct INTEGER;
  v_net INTEGER;
  v_user_alloc INTEGER;
  v_platform_alloc INTEGER;
BEGIN
  SELECT * INTO v_entry FROM public.revenue_ledger WHERE transaction_id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_entry.status <> 'VERIFIED' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS_TRANSITION');
  END IF;
  IF p_gross_cents <= 0 OR p_fees_cents < 0 OR p_fees_cents > p_gross_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_REVENUE_AMOUNT');
  END IF;

  SELECT user_share_pct INTO v_share_pct FROM public.revenue_config WHERE id = 'global';
  v_share_pct := COALESCE(v_share_pct, 50);
  v_net := p_gross_cents - p_fees_cents;
  v_user_alloc := FLOOR((v_net * v_share_pct) / 100.0);
  v_platform_alloc := v_net - v_user_alloc;

  UPDATE public.revenue_ledger
  SET gross_revenue_usd_cents = p_gross_cents,
      fees_adjustments_usd_cents = p_fees_cents,
      net_approved_revenue_usd_cents = v_net,
      user_share_pct_applied = v_share_pct,
      user_allocation_usd_cents = v_user_alloc,
      earnflow_allocation_usd_cents = v_platform_alloc,
      status = 'APPROVED',
      approval_timestamp = now()
  WHERE transaction_id = p_transaction_id;

  INSERT INTO public.revenue_user_accounts (telegram_user_id)
  VALUES (v_entry.telegram_user_id)
  ON CONFLICT (telegram_user_id) DO NOTHING;

  UPDATE public.revenue_user_accounts
  SET pending_rewards_usd_cents = GREATEST(0, pending_rewards_usd_cents - v_entry.pending_estimated_user_usd_cents),
      approved_rewards_usd_cents = approved_rewards_usd_cents + v_user_alloc,
      available_withdrawal_usd_cents = available_withdrawal_usd_cents + v_user_alloc,
      total_lifetime_earnings_usd_cents = total_lifetime_earnings_usd_cents + v_user_alloc,
      updated_at = now()
  WHERE telegram_user_id = v_entry.telegram_user_id;

  RETURN jsonb_build_object(
    'ok', true,
    'net_approved_cents', v_net,
    'user_allocation_cents', v_user_alloc,
    'earnflow_allocation_cents', v_platform_alloc
  );
END;
$$;

-- Atomic settlement function enforcing APPROVED -> SETTLED
CREATE OR REPLACE FUNCTION public.settle_ad_revenue(p_transaction_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM public.revenue_ledger WHERE transaction_id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_status <> 'APPROVED' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS_TRANSITION');
  END IF;

  UPDATE public.revenue_ledger
  SET status = 'SETTLED',
      settlement_timestamp = now()
  WHERE transaction_id = p_transaction_id;

  RETURN jsonb_build_object('ok', true, 'code', 'SETTLED');
END;
$$;

-- Atomic reversal function preserving records & avoiding negative wallet balances
CREATE OR REPLACE FUNCTION public.reverse_ad_revenue(
  p_transaction_id TEXT,
  p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_entry public.revenue_ledger%ROWTYPE;
  v_avail INTEGER;
  v_recovered INTEGER;
  v_shortfall INTEGER;
BEGIN
  SELECT * INTO v_entry FROM public.revenue_ledger WHERE transaction_id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_entry.status NOT IN ('APPROVED', 'SETTLED') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_STATUS_TRANSITION');
  END IF;

  SELECT available_withdrawal_usd_cents INTO v_avail
  FROM public.revenue_user_accounts
  WHERE telegram_user_id = v_entry.telegram_user_id
  FOR UPDATE;

  v_avail := COALESCE(v_avail, 0);
  v_recovered := LEAST(v_avail, v_entry.user_allocation_usd_cents);
  v_shortfall := v_entry.user_allocation_usd_cents - v_recovered;

  UPDATE public.revenue_user_accounts
  SET available_withdrawal_usd_cents = available_withdrawal_usd_cents - v_recovered,
      approved_rewards_usd_cents = GREATEST(0, approved_rewards_usd_cents - v_entry.user_allocation_usd_cents),
      total_lifetime_earnings_usd_cents = GREATEST(0, total_lifetime_earnings_usd_cents - v_entry.user_allocation_usd_cents),
      rejected_rewards_usd_cents = rejected_rewards_usd_cents + v_entry.user_allocation_usd_cents,
      reversed_adjustments_due_usd_cents = reversed_adjustments_due_usd_cents + v_shortfall,
      updated_at = now()
  WHERE telegram_user_id = v_entry.telegram_user_id;

  UPDATE public.revenue_ledger
  SET status = 'REVERSED',
      reversed_at = now(),
      rejection_or_reversal_reason = p_reason,
      documented_adjustment_usd_cents = v_shortfall
  WHERE transaction_id = p_transaction_id;

  INSERT INTO public.revenue_adjustments (
    adjustment_id, transaction_id, telegram_user_id, platform,
    original_user_allocation_usd_cents, recovered_from_available_usd_cents,
    documented_shortfall_due_usd_cents, reason
  ) VALUES (
    'adj_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
    p_transaction_id, v_entry.telegram_user_id, v_entry.platform,
    v_entry.user_allocation_usd_cents, v_recovered, v_shortfall, p_reason
  );

  RETURN jsonb_build_object('ok', true, 'recovered', v_recovered, 'shortfall', v_shortfall);
END;
$$;
