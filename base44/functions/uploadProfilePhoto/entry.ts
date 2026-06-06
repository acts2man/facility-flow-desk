import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { base64Data, filename } = await req.json();

    if (!base64Data || !filename) {
      return Response.json({ error: 'Missing base64Data or filename' }, { status: 400 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Ensure bucket exists
    const { data: buckets } = await supabase.storage.listBuckets();
    const bucketExists = buckets.some(b => b.name === 'Profile Photos');

    if (!bucketExists) {
      await supabase.storage.createBucket('Profile Photos', { public: true });
    } else {
      // Ensure existing bucket is public
      await supabase.storage.updateBucket('Profile Photos', { public: true });
    }

    // Convert base64 to binary
    const binaryString = atob(base64Data.split(',')[1] || base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const { data, error } = await supabase.storage
      .from('Profile Photos')
      .upload(filename, bytes, { upsert: true, contentType: 'image/jpeg' });

    if (error) {
      throw new Error(`Upload failed: ${error.message}`);
    }

    // Get a permanent public URL
    const { data: publicData } = supabase.storage
      .from('Profile Photos')
      .getPublicUrl(filename);

    const publicUrl = publicData.publicUrl;

    // Update user entity and auth with permanent URL
    await base44.auth.updateMe({ profile_picture_url: publicUrl });
    await base44.asServiceRole.entities.User.update(user.id, { profile_picture_url: publicUrl });

    return Response.json({
      success: true,
      filename: filename,
      url: publicUrl,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});