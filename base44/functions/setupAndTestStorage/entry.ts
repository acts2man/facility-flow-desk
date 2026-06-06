import { createClient } from 'npm:@supabase/supabase-js@2.38.4';

Deno.serve(async (req) => {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Missing Supabase credentials' }, { status: 500 });
    }

    // Use service role key (bypasses all RLS)
    const supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false }
    });

    const buckets = ['ivr-audio', 'facility-documents', 'resident-documents'];
    const results = { buckets: [] };

    // Ensure all buckets exist and are public
    for (const bucketName of buckets) {
      try {
        const { data: existing } = await supabase.storage.listBuckets();
        const bucketExists = existing?.some((b) => b.name === bucketName);

        if (!bucketExists) {
          const { error: createErr } = await supabase.storage.createBucket(bucketName, {
            public: true,
          });
          if (createErr) throw createErr;
          results.buckets.push({ name: bucketName, action: 'created', public: true });
        } else {
          // Ensure it's set to public
          const { error: updateErr } = await supabase.storage.updateBucket(bucketName, {
            public: true,
          });
          if (updateErr) throw updateErr;
          results.buckets.push({ name: bucketName, action: 'updated', public: true });
        }
      } catch (err) {
        results.buckets.push({ name: bucketName, error: err.message });
      }
    }

    return Response.json({ success: true, ...results });
  } catch (error) {
    return Response.json({ error: error.message, success: false }, { status: 500 });
  }
});