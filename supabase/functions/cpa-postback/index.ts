import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { conversionId, status } = await req.json();
  if (!conversionId || !status) return Response.json({ error: 'Missing fields' }, { status: 400 });

  if (status === 'approved') {
    await supabase.rpc('approve_reward', { p_conversion_id: conversionId });
    await supabase.rpc('credit_referral_commission', { p_conversion_id: conversionId });
  } else if (status === 'rejected') {
    await supabase.rpc('reject_reward', { p_conversion_id: conversionId });
  } else if (status === 'reversed') {
    await supabase.rpc('reverse_reward', { p_conversion_id: conversionId });
  }

  return Response.json({ ok: true, conversionId, status });
});
