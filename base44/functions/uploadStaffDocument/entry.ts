import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.39.3';

const BUCKET = 'staff-documents';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL'),
      Deno.env.get('SUPABASE_KEY')
    );

    const { staffId, staffSlug, fileBase64, fileName, fileType, category } = await req.json();
    if (!staffId || !fileBase64 || !fileName) {
      return Response.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Ensure bucket exists and is public
    const { data: buckets } = await supabase.storage.listBuckets();
    const bucketExists = buckets?.some(b => b.name === BUCKET);
    if (!bucketExists) {
      await supabase.storage.createBucket(BUCKET, { public: true });
    }

    // Decode base64 to binary
    const base64Data = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
    const binaryStr = atob(base64Data);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    // Path: staff-documents/{staff-slug}/{category}/{timestamp}_{filename}
    const slug = staffSlug || staffId;
    const categoryFolder = (category || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const path = `${slug}/${categoryFolder}/${Date.now()}_${fileName}`;

    const { error: uploadError } = await supabase.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: fileType || 'application/octet-stream', upsert: false });

    if (uploadError) {
      return Response.json({ error: uploadError.message }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(path);

    return Response.json({ file_url: urlData.publicUrl, storage_path: path });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});