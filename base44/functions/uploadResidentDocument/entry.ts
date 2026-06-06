/**
 * Upload Resident Documents to Supabase
 * Stores PDFs/documents in resident-documents bucket
 * Returns public Supabase URL
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const BUCKET = 'resident-documents';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { resident_id, filename, base64Data } = await req.json();

    if (!resident_id || !filename || !base64Data) {
      return Response.json(
        { error: 'Missing resident_id, filename, or base64Data' },
        { status: 400 }
      );
    }

    // Convert base64 to binary
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Generate path: resident_documents/{resident_id}/documents/{timestamp}-{filename}
    const timestamp = new Date().getTime();
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = `${resident_id}/documents/${timestamp}-${safeName}`;

    // Determine MIME type from filename
    const ext = safeName.split('.').pop()?.toLowerCase();
    const mimeMap = {
      pdf: 'application/pdf',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      doc: 'application/msword',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const contentType = mimeMap[ext] || 'application/pdf';

    // Upload to Supabase
    const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${filePath}`;
    const uploadResponse = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': contentType,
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

    console.log(`[uploadResidentDocument] Successfully uploaded: ${filename} → ${publicUrl}`);

    return Response.json({
      success: true,
      publicUrl,
      bucket: BUCKET,
      filename: safeName,
    });
  } catch (error) {
    console.error('[uploadResidentDocument] Error:', error.message);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});