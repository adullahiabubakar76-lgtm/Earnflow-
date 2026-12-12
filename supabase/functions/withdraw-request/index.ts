import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { userId, methodId, amountUsdCents, payoutDetails, country } = await req.json();

  if (!userId || !methodId || !amountUsdCents || amountUsdCents < 500 || !payoutDetails) {
    return Response.json({ error: 'Invalid withdrawal payload (minimum $5.00)' }, { status: 400 });
  }

  const { data: withdrawalId, error } = await supabase.rpc('reserve_withdrawal_funds', {
    p_user_id: userId,
    p_method_id: methodId,
    p_amount_cents: amountUsdCents,
    p_payout_details: payoutDetails,
    p_country: String(country || 'US').toUpperCase().slice(0, 2),
  });

  if (error) return Response.json({ error: error.message }, { status: 400 });
  return Response.json({ ok: true, withdrawalId });
});
