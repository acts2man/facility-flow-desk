import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_KEY');

Deno.serve(async (req) => {
  try {
    const { optionId } = await req.json();

    if (!optionId) {
      return Response.json({ error: 'optionId is required' }, { status: 400 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { error } = await supabase.from('facility_ivr_options').delete().eq('id', optionId);

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }

    return Response.json({ message: 'IVR option deleted successfully' });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});