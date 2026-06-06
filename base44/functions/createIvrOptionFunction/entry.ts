import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_KEY');

Deno.serve(async (req) => {
  try {
    const { facilityId, digit, label, actionType, targetNumber, targetKey, sortOrder } = await req.json();

    if (!facilityId || !digit || !label || !actionType) {
      return Response.json(
        { error: 'facilityId, digit, label, and actionType are required' },
        { status: 400 }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data, error } = await supabase
      .from('facility_ivr_options')
      .insert({
        facility_id: facilityId,
        digit,
        label,
        action_type: actionType,
        target_number: targetNumber || null,
        target_key: targetKey || null,
        sort_order: sortOrder ?? 0,
      })
      .select()
      .single();

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }

    return Response.json({ option: data });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});