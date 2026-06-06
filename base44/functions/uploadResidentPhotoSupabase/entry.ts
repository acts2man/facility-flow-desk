import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { residentId, filename, base64Data, mimeType } = await req.json();

    if (!residentId || !filename || !base64Data) {
      return Response.json({ error: 'Missing residentId, filename, or base64Data' }, { status: 400 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Decode base64 to binary
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const ext = filename.split('.').pop() || 'jpg';
    const storagePath = `resident-photos/${residentId}-${Date.now()}.${ext}`;

    // Upload to Supabase Storage
    const { data, error } = await supabase.storage
      .from('Resident Photos')
      .upload(storagePath, bytes, {
        contentType: mimeType || `image/${ext}`,
      });

    if (error) {
      throw new Error(`Supabase upload failed: ${error.message}`);
    }

    // Get public URL
    const { data: publicUrl } = supabase.storage
      .from('Resident Photos')
      .getPublicUrl(storagePath);

    // Update resident with photo URL
    await base44.asServiceRole.entities.Resident.update(residentId, {
      photo_url: publicUrl.publicUrl,
    });

    return Response.json({
      success: true,
      photoUrl: publicUrl.publicUrl,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});