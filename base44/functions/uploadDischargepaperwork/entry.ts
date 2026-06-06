/**
 * Upload Discharge Paperwork to Supabase
 * Stores PDF/documents in discharge-paperwork bucket
 * Returns public Supabase URL
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const BUCKET = 'discharge-paperwork';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { filename, base64Data } = await req.json();

    if (!filename || !base64Data) {
      return Response.json(
        { error: 'Missing filename or base64Data' },
        { status: 400 }
      );
    }

    // Convert base64 to binary
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Generate unique path with timestamp
    const timestamp = new Date().getTime();
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = `${timestamp}-${safeName}`;

    // Upload to Supabase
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
      const error = await uploadResponse.text();
      console.error('Upload error:', error);
      throw new Error(`Upload failed: ${uploadResponse.status}`);
    }

    // Return public URL
    const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${filePath}`;

    console.log(`[uploadDischargepaperwork] Successfully uploaded: ${filename} → ${publicUrl}`);

    return Response.json({
      success: true,
      publicUrl,
      bucket: BUCKET,
      filename: safeName,
    });
  } catch (error) {
    console.error('[uploadDischargepaperwork] Error:', error.message);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});