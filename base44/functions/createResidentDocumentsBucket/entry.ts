import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_KEY');

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Create the bucket
    const { data, error } = await supabase.storage.createBucket('resident-documents', {
      public: true,
      allowedMimeTypes: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'image/jpeg',
        'image/png'
      ],
    });

    if (error && error.message !== 'The resource already exists') {
      return Response.json({ error: error.message }, { status: 500 });
    }

    // Verify bucket exists and is public
    const { data: buckets, error: listError } = await supabase.storage.listBuckets();
    if (listError) {
      return Response.json({ error: listError.message }, { status: 500 });
    }

    const bucket = buckets.find(b => b.name === 'resident-documents');

    return Response.json({
      success: true,
      bucket_name: bucket?.name,
      public: bucket?.public,
      created_at: bucket?.created_at,
      message: data ? 'Bucket created successfully' : 'Bucket already existed',
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});