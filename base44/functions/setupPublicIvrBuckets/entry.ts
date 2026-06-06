import { createClient } from 'npm:@supabase/supabase-js@2.38.4';

Deno.serve(async (req) => {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const results = { buckets: [] };

    const buckets = ['ivr-audio', 'facility-documents', 'resident-documents'];

    for (const bucketName of buckets) {
      try {
        // List existing buckets
        const { data: existing } = await supabase.storage.listBuckets();
        const bucketExists = existing?.some((b) => b.name === bucketName);

        if (!bucketExists) {
          // Create bucket as public
          await supabase.storage.createBucket(bucketName, { public: true });
          results.buckets.push({ name: bucketName, status: 'created' });
        } else {
          // Update bucket to be public if it exists
          await supabase.storage.updateBucket(bucketName, { public: true });
          results.buckets.push({ name: bucketName, status: 'public' });
        }
      } catch (err) {
        results.buckets.push({ name: bucketName, error: err.message });
      }
    }

    return Response.json({ success: true, ...results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});