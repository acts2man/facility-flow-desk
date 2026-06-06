import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_KEY');

Deno.serve(async (req) => {
  try {
    const { facilityId } = await req.json();

    if (!facilityId) {
      return Response.json({ error: 'facilityId is required' }, { status: 400 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data, error } = await supabase
      .from('facilities')
      .select('*')
      .eq('id', facilityId)
      .single();

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }

    if (!data) {
      return Response.json({ error: 'Facility not found' }, { status: 404 });
    }

    return Response.json({ facility: data });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});