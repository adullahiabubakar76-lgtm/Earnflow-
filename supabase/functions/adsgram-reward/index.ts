import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return Response.json({ ok: false, error: 'Method Not Allowed' }, { status: 405 });
  }

  const url = new URL(req.url);
  const rawParams: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    rawParams[key] = value;
  });

  if (req.method === 'POST') {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(body ?? {})) {
        if (typeof v === 'string' || typeof v === 'number') {
          rawParams[k] = String(v);
        }
      }
    } catch {
      // Ignore empty/non-JSON POST bodies and rely on query params
    }
  }

  const clientIp =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

  // Optional IP allowlist once AdsGram confirms outbound callback IPs
  const allowedIps = Deno.env.get('ADSGRAM_ALLOWED_IPS');
  if (allowedIps && allowedIps.trim()) {
    const allowedList = allowedIps.split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowedList.includes(clientIp)) {
      return Response.json(
        { ok: false, code: 'INVALID_SECRET_OR_IP', error: 'Unauthorized callback IP' },
        { status: 403 }
      );
    }
  }

  // Optional configurable shared secret
  const expectedSecret = Deno.env.get('ADSGRAM_REWARD_SECRET');
  if (expectedSecret) {
    const provided = rawParams.secret || '';
    if (!provided || !constantTimeEquals(expectedSecret, provided)) {
      return Response.json(
        { ok: false, code: 'INVALID_SECRET_OR_IP', error: 'Invalid callback secret' },
        { status: 401 }
      );
    }
  }

  const userParamCandidates = [
    Deno.env.get('ADSGRAM_USER_ID_PARAM') || 'userid',
    'telegramId',
    'tgid',
    'user_id',
  ];
  const claimParamCandidates = [
    Deno.env.get('ADSGRAM_CLAIM_ID_PARAM') || 'claim_id',
    'record_id',
    'reward_id',
    'event_id',
    'cid',
  ];

  let tgIdStr: string | null = null;
  for (const key of userParamCandidates) {
    const val = rawParams[key]?.trim();
    if (val && /^\d+$/.test(val)) {
      tgIdStr = val;
      break;
    }
  }

  if (!tgIdStr) {
    return Response.json(
      { ok: false, code: 'INVALID_PARAMETERS', error: 'Missing numeric Telegram user ID' },
      { status: 400 }
    );
  }

  let claimReference: string | null = null;
  for (const key of claimParamCandidates) {
    const val = rawParams[key]?.trim();
    if (val && val.length <= 128) {
      claimReference = val;
      break;
    }
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data, error } = await supabase.rpc('process_adsgram_reward', {
    p_telegram_user_id: Number(tgIdStr),
    p_claim_reference: claimReference,
    p_client_ip: clientIp,
    p_http_method: req.method,
    p_raw_params: rawParams,
  });

  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }

  const httpStatus = Number(data?.http_status || 200);
  return Response.json(data, { status: httpStatus });
});
