import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // List files in the Resident Photos bucket - try root first
    const { data, error } = await supabase.storage
      .from('Resident Photos')
      .list('', { limit: 1000 });

    console.log('[DEBUG] Supabase response:', { data, error });

    if (error) {
      throw new Error(`Failed to list photos: ${error.message}`);
    }

    // Generate signed URLs (valid for 1 hour) for each photo
    const photosWithUrls = await Promise.all(
      (data || []).map(async (photo) => {
        const { data: signedData, error: signError } = await supabase.storage
          .from('Resident Photos')
          .createSignedUrl(photo.name, 3600);
        return {
          ...photo,
          url: signError ? null : signedData.signedUrl
        };
      })
    );

    return Response.json({ photos: photosWithUrls });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});