import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { residentId, base64Data, filename } = await req.json();

    if (!residentId || !base64Data || !filename) {
      return Response.json({ error: 'Missing residentId, base64Data, or filename' }, { status: 400 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Convert base64 to binary
    const binaryString = atob(base64Data.split(',')[1] || base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Upload to Supabase
    const { data, error } = await supabase.storage
      .from('Resident Photos')
      .upload(filename, bytes, { upsert: true });

    if (error) {
      throw new Error(`Upload failed: ${error.message}`);
    }

    // Update resident with just the filename
    const resident = await base44.entities.Resident.get(residentId);
    await base44.entities.Resident.update(residentId, {
      photo_url: filename,
    });

    return Response.json({
      success: true,
      filename: filename,
      residentName: `${resident.first_name} ${resident.last_name}`,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});