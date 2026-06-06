import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { filename } = await req.json();

    if (!filename) {
      return Response.json({ error: 'No filename provided' }, { status: 400 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Generate a fresh signed URL (valid for 1 hour)
    const { data: signedData, error: signError } = await supabase.storage
      .from('Resident Photos')
      .createSignedUrl(filename, 3600);

    if (signError) {
      throw new Error(`Failed to generate signed URL: ${signError.message}`);
    }

    return Response.json({ url: signedData.signedUrl });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});