import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const secret = Deno.env.get('ADSUN_WEBHOOK_SECRET');
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const body = await req.json();
  const { eventId, userId, campaignId, networkId, amountCents, signature } = body;
  if (!eventId || !userId || !campaignId || !amountCents) {
    return Response.json({ error: 'Missing callback parameters' }, { status: 400 });
  }

  if (secret) {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBytes = await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`${eventId}:${userId}:${campaignId}`)
    );
    const expected = Array.from(new Uint8Array(sigBytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (expected !== signature) return Response.json({ error: 'Invalid signature' }, { status: 401 });
  }

  const { data: txId, error } = await supabase.rpc('credit_pending_reward', {
    p_user_id: userId,
    p_amount_cents: amountCents,
    p_reference: eventId,
    p_idempotency_key: `ad_${networkId}_${eventId}`,
    p_source: `${networkId}: ${campaignId}`,
  });

  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true, txId });
});
