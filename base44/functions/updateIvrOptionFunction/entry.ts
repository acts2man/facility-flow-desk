import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_KEY');

Deno.serve(async (req) => {
  try {
    const { optionId, updates } = await req.json();

    if (!optionId || !updates) {
      return Response.json({ error: 'optionId and updates are required' }, { status: 400 });
    }

    const updateData = {};
    if (updates.digit !== undefined) updateData.digit = updates.digit;
    if (updates.label !== undefined) updateData.label = updates.label;
    if (updates.actionType !== undefined) updateData.action_type = updates.actionType;
    if (updates.targetNumber !== undefined) updateData.target_number = updates.targetNumber;
    if (updates.targetKey !== undefined) updateData.target_key = updates.targetKey;
    if (updates.sortOrder !== undefined) updateData.sort_order = updates.sortOrder;
    if (updates.isActive !== undefined) updateData.is_active = updates.isActive;

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data, error } = await supabase
      .from('facility_ivr_options')
      .update(updateData)
      .eq('id', optionId)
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