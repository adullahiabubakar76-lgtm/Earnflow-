-- ============================================================================
-- EARNFLOW — AdsGram Telegram Bot Reward URL Integration Schema & Atomic RPC
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. BOT USERS (Permanent Telegram User ID Ledger)
CREATE TABLE IF NOT EXISTS public.bot_users (
  telegram_user_id BIGINT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  balance_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (balance_usd_cents >= 0),
  total_earned_usd_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_earned_usd_cents >= 0),
  suspicious_flags INTEGER NOT NULL DEFAULT 0 CHECK (suspicious_flags >= 0),
  last_claim_at TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. ADSGRAM BOT AD SESSIONS (1-Hour Reward Claim Window)
CREATE TABLE IF NOT EXISTS public.adsgram_ad_sessions (
  session_id TEXT PRIMARY KEY,
  telegram_user_id BIGINT NOT NULL REFERENCES public.bot_users(telegram_user_id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'claimed', 'expired')),
  sandbox_mode BOOLEAN NOT NULL DEFAULT FALSE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '1 hour')
);
CREATE INDEX IF NOT EXISTS idx_adsgram_sessions_user_status
  ON public.adsgram_ad_sessions(telegram_user_id, status, issued_at);

-- 3. ADSGRAM REWARD TRANSACTIONS (Unique Constraint Prevents Duplicate Claims)
CREATE TABLE IF NOT EXISTS public.adsgram_reward_transactions (
  transaction_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_user_id BIGINT NOT NULL REFERENCES public.bot_users(telegram_user_id) ON DELETE CASCADE,
  reward_amount_usd_cents INTEGER NOT NULL CHECK (reward_amount_usd_cents >= 0),
  claim_reference TEXT NOT NULL UNIQUE,
  session_id TEXT REFERENCES public.adsgram_ad_sessions(session_id) ON DELETE SET NULL,
  transaction_status TEXT NOT NULL CHECK (transaction_status IN ('completed', 'rejected', 'duplicate')),
  reason TEXT,
  sandbox_mode BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_adsgram_tx_tgid_created
  ON public.adsgram_reward_transactions(telegram_user_id, created_at DESC);

-- 4. ADSGRAM CALLBACK REQUEST LOGS
CREATE TABLE IF NOT EXISTS public.adsgram_request_logs (
  log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_user_id BIGINT,
  client_ip TEXT NOT NULL,
  http_method TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT NOT NULL,
  raw_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_adsgram_logs_created ON public.adsgram_request_logs(created_at DESC);

-- 5. ADSGRAM RUNTIME CONFIG
CREATE TABLE IF NOT EXISTS public.adsgram_config (
  id TEXT PRIMARY KEY DEFAULT 'global',
  reward_amount_usd_cents INTEGER NOT NULL DEFAULT 2 CHECK (reward_amount_usd_cents BETWEEN 1 AND 500),
  min_watch_seconds INTEGER NOT NULL DEFAULT 3 CHECK (min_watch_seconds BETWEEN 0 AND 120),
  max_claims_per_hour INTEGER NOT NULL DEFAULT 20 CHECK (max_claims_per_hour BETWEEN 1 AND 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.adsgram_config(id) VALUES ('global') ON CONFLICT (id) DO NOTHING;

-- ROW LEVEL SECURITY (Admin Console Read + Server Service Role Execution)
ALTER TABLE public.bot_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adsgram_ad_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adsgram_reward_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adsgram_request_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adsgram_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "bot_users_admin_read" ON public.bot_users;
CREATE POLICY "bot_users_admin_read" ON public.bot_users FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "adsgram_sessions_admin_read" ON public.adsgram_ad_sessions;
CREATE POLICY "adsgram_sessions_admin_read" ON public.adsgram_ad_sessions FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "adsgram_tx_admin_read" ON public.adsgram_reward_transactions;
CREATE POLICY "adsgram_tx_admin_read" ON public.adsgram_reward_transactions FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "adsgram_logs_admin_read" ON public.adsgram_request_logs;
CREATE POLICY "adsgram_logs_admin_read" ON public.adsgram_request_logs FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "adsgram_config_admin_rw" ON public.adsgram_config;
CREATE POLICY "adsgram_config_admin_rw" ON public.adsgram_config FOR ALL USING (public.is_admin());

-- ATOMIC TRANSACTIONAL REWARD PROCESSOR (Prevents Race Conditions & Duplicate Claims)
CREATE OR REPLACE FUNCTION public.process_adsgram_reward(
  p_telegram_user_id BIGINT,
  p_claim_reference TEXT,
  p_client_ip TEXT,
  p_http_method TEXT,
  p_raw_params JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_cfg public.adsgram_config%ROWTYPE;
  v_session public.adsgram_ad_sessions%ROWTYPE;
  v_user public.bot_users%ROWTYPE;
  v_tx_id UUID;
  v_recent_claims INTEGER;
  v_elapsed_sec NUMERIC;
  v_effective_claim_ref TEXT;
BEGIN
  SELECT * INTO v_cfg FROM public.adsgram_config WHERE id = 'global';
  IF NOT FOUND THEN
    INSERT INTO public.adsgram_config(id) VALUES ('global') ON CONFLICT DO NOTHING;
    SELECT * INTO v_cfg FROM public.adsgram_config WHERE id = 'global';
  END IF;

  -- Duplicate reference guard
  IF p_claim_reference IS NOT NULL AND char_length(trim(p_claim_reference)) > 0 THEN
    IF EXISTS (SELECT 1 FROM public.adsgram_reward_transactions WHERE claim_reference = trim(p_claim_reference)) THEN
      INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
      VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'rejected_duplicate', 'Duplicate claim reference', p_raw_params);
      RETURN jsonb_build_object('ok', false, 'http_status', 409, 'code', 'DUPLICATE_CLAIM', 'message', 'Claim already processed.');
    END IF;
  END IF;

  -- Hourly per-user cap
  SELECT COUNT(*) INTO v_recent_claims
  FROM public.adsgram_reward_transactions
  WHERE telegram_user_id = p_telegram_user_id
    AND transaction_status = 'completed'
    AND created_at >= (now() - INTERVAL '1 hour');

  IF v_recent_claims >= v_cfg.max_claims_per_hour THEN
    UPDATE public.bot_users SET suspicious_flags = suspicious_flags + 1, updated_at = now()
    WHERE telegram_user_id = p_telegram_user_id;
    INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
    VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'suspicious', 'Exceeded hourly claim cap', p_raw_params);
    RETURN jsonb_build_object('ok', false, 'http_status', 429, 'code', 'RATE_LIMITED', 'message', 'Hourly limit reached.');
  END IF;

  -- Lock oldest active server-issued session (< 1 hour)
  SELECT * INTO v_session
  FROM public.adsgram_ad_sessions
  WHERE telegram_user_id = p_telegram_user_id
    AND status = 'issued'
    AND expires_at >= now()
  ORDER BY issued_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.adsgram_ad_sessions
      WHERE telegram_user_id = p_telegram_user_id AND status = 'issued' AND expires_at < now()
    ) THEN
      UPDATE public.adsgram_ad_sessions SET status = 'expired'
      WHERE telegram_user_id = p_telegram_user_id AND status = 'issued' AND expires_at < now();
      INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
      VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'rejected_expired', 'Ad session expired (>1 hour)', p_raw_params);
      RETURN jsonb_build_object('ok', false, 'http_status', 410, 'code', 'SESSION_EXPIRED', 'message', 'Ad link expired after 1 hour.');
    END IF;

    INSERT INTO public.bot_users(telegram_user_id, suspicious_flags)
    VALUES (p_telegram_user_id, 1)
    ON CONFLICT (telegram_user_id) DO UPDATE
      SET suspicious_flags = public.bot_users.suspicious_flags + 1, updated_at = now();

    INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
    VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'rejected_no_session', 'No active server-issued ad session', p_raw_params);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'code', 'NO_ACTIVE_AD_SESSION', 'message', 'Watch an ad in the bot first.');
  END IF;

  -- Cooldown guard
  v_elapsed_sec := EXTRACT(EPOCH FROM (now() - v_session.issued_at));
  IF v_elapsed_sec < v_cfg.min_watch_seconds THEN
    UPDATE public.bot_users SET suspicious_flags = suspicious_flags + 1, updated_at = now()
    WHERE telegram_user_id = p_telegram_user_id;
    INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
    VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'rejected_cooldown', 'Claim attempted before min watch time', p_raw_params);
    RETURN jsonb_build_object('ok', false, 'http_status', 429, 'code', 'TOO_FAST_COOLDOWN', 'message', 'Wait for the ad to finish first.');
  END IF;

  v_effective_claim_ref := COALESCE(NULLIF(trim(p_claim_reference), ''), v_session.session_id);

  UPDATE public.adsgram_ad_sessions SET status = 'claimed' WHERE session_id = v_session.session_id;

  INSERT INTO public.adsgram_reward_transactions(
    telegram_user_id, reward_amount_usd_cents, claim_reference, session_id, transaction_status, sandbox_mode
  )
  VALUES (
    p_telegram_user_id, v_cfg.reward_amount_usd_cents, v_effective_claim_ref, v_session.session_id, 'completed', v_session.sandbox_mode
  )
  RETURNING transaction_id INTO v_tx_id;

  UPDATE public.bot_users
  SET balance_usd_cents = balance_usd_cents + v_cfg.reward_amount_usd_cents,
      total_earned_usd_cents = total_earned_usd_cents + v_cfg.reward_amount_usd_cents,
      last_claim_at = now(),
      updated_at = now()
  WHERE telegram_user_id = p_telegram_user_id
  RETURNING * INTO v_user;

  INSERT INTO public.adsgram_request_logs(telegram_user_id, client_ip, http_method, outcome, detail, raw_params)
  VALUES (p_telegram_user_id, p_client_ip, p_http_method, 'credited', 'Credited via session ' || v_session.session_id, p_raw_params);

  RETURN jsonb_build_object(
    'ok', true,
    'http_status', 200,
    'code', 'CREDITED',
    'transaction_id', v_tx_id,
    'reward_amount_usd_cents', v_cfg.reward_amount_usd_cents,
    'new_balance_usd_cents', v_user.balance_usd_cents
  );
END;
$$;
