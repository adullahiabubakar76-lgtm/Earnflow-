import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const encoder = new TextEncoder();

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(sig);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN');
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (!botToken) return Response.json({ error: 'TELEGRAM_BOT_TOKEN not configured' }, { status: 500 });

  const { initData, country = 'US' } = await req.json();
  const params = new URLSearchParams(initData || '');
  const hash = params.get('hash');
  const userJson = params.get('user');
  const authDate = Number(params.get('auth_date'));
  if (!hash || !userJson || !authDate) return Response.json({ error: 'Invalid initData' }, { status: 400 });
  if (Math.floor(Date.now() / 1000) - authDate > 86400) {
    return Response.json({ error: 'initData expired' }, { status: 401 });
  }

  const pairs: string[] = [];
  params.forEach((v, k) => { if (k !== 'hash') pairs.push(`${k}=${v}`); });
  pairs.sort();
  const secretKey = await hmacSha256(encoder.encode('WebAppData'), botToken);
  const computed = toHex(await hmacSha256(secretKey, pairs.join('\n')));
  if (computed !== hash) return Response.json({ error: 'HMAC verification failed' }, { status: 401 });

  const tgUser = JSON.parse(userJson);
  const supabase = createClient(supabaseUrl, serviceKey);
  const referralCode = `EF${String(tgUser.id).slice(-6)}`;

  const { data: profile, error } = await supabase
    .from('profiles')
    .upsert({
      telegram_user_id: tgUser.id,
      first_name: tgUser.first_name,
      username: tgUser.username ?? null,
      country: String(country).toUpperCase().slice(0, 2),
      language: tgUser.language_code ?? 'en',
      referral_code: referralCode,
    }, { onConflict: 'telegram_user_id' })
    .select()
    .single();

  if (error) return Response.json({ error: error.message }, { status: 500 });

  await supabase.from('wallet_accounts').upsert({ user_id: profile.id }, { onConflict: 'user_id' });
  await supabase.from('user_settings').upsert({ user_id: profile.id }, { onConflict: 'user_id' });

  return Response.json({ verified: true, profile });
});
