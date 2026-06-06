/**
 * Upload Care Home Activity Photos to Supabase
 * Stores activity photos/logs in care-home-activity bucket
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const BUCKET = 'care-home-activity';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { care_home_id, activity_type, filename, base64Data } = await req.json();

    if (!care_home_id || !filename || !base64Data) {
      return Response.json(
        { error: 'Missing care_home_id, filename, or base64Data' },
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
    const type = activity_type || 'other';
    const filePath = `${care_home_id}/${type}/${timestamp}-${safeName}`;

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
    console.error('[uploadCareHomeActivity] Error:', error.message);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});