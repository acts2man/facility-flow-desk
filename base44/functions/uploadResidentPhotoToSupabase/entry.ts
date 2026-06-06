import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE = Deno.env.get('SUPABASE_KEY');

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { residentId, base64Data } = await req.json();
    if (!residentId || !base64Data) {
      return Response.json({ error: 'Missing residentId or base64Data' }, { status: 400 });
    }

    // Convert base64 to binary
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Upload with service role. The object key is fixed per resident
    // (resident-photos/{residentId}/profile.jpg) so replace uploads hit the
    // same path. Supabase's storage POST endpoint refuses to overwrite an
    // existing object unless `x-upsert: true` is set — without it, the first
    // upload succeeds and every "Change Photo" thereafter fails. Using PUT
    // (the canonical update verb) plus the upsert header is the documented
    // Supabase pattern for in-place replace.
    const uploadUrl = `${SUPABASE_URL}/storage/v1/object/resident-photos/${residentId}/profile.jpg`;
    const uploadResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE}`,
        'Content-Type': 'image/jpeg',
        'x-upsert': 'true',
        'Cache-Control': 'no-cache',
      },
      body: bytes,
    });

    if (!uploadResponse.ok) {
      const error = await uploadResponse.text();
      console.error('Upload error:', uploadResponse.status, error);
      throw new Error(`Upload failed: ${uploadResponse.status} ${error}`);
    }

    // Public URL is stable across replaces. Append a cache-buster so the
    // browser doesn't keep showing the old photo from disk cache.
    const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/resident-photos/${residentId}/profile.jpg?v=${Date.now()}`;
    return Response.json({ publicUrl });
  } catch (error) {
    console.error('Error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});