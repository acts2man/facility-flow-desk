/**
 * Upload Facility Images to Supabase
 * Stores photos/images in facility-images bucket
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const BUCKET = 'facility-images';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { facility_id, image_type, filename, base64Data } = await req.json();

    if (!facility_id || !filename || !base64Data) {
      return Response.json(
        { error: 'Missing facility_id, filename, or base64Data' },
        { status: 400 }
      );
    }

    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const timestamp = new Date().getTime();
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const type = image_type || 'other';
    const filePath = `${facility_id}/${type}/${timestamp}-${safeName}`;

    const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${filePath}`;
    const uploadResponse = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/octet-stream',
      },
      body: bytes,
    });

    if (!uploadResponse.ok) {
      throw new Error(`Upload failed: ${uploadResponse.status}`);
    }

    const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${filePath}`;

    return Response.json({
      success: true,
      publicUrl,
      bucket: BUCKET,
      filename: safeName,
    });
  } catch (error) {
    console.error('[uploadFacilityImage] Error:', error.message);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});