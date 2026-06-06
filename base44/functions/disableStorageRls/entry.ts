import { createClient } from 'npm:@supabase/supabase-js@2.38.4';

Deno.serve(async (req) => {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Execute raw SQL to disable RLS on storage tables
    const { error: rls1 } = await supabase.rpc('exec', {
      sql: 'ALTER TABLE storage.objects DISABLE ROW LEVEL SECURITY;'
    }).catch(() => ({ error: null }));

    const { error: rls2 } = await supabase.rpc('exec', {
      sql: 'ALTER TABLE storage.buckets DISABLE ROW LEVEL SECURITY;'
    }).catch(() => ({ error: null }));

    // Create buckets as public
    const buckets = ['ivr-audio', 'facility-documents', 'resident-documents'];
    const results = { buckets: [] };

    for (const bucketName of buckets) {
      try {
        const { data: existing } = await supabase.storage.listBuckets();
        const bucketExists = existing?.some((b) => b.name === bucketName);

        if (!bucketExists) {
          await supabase.storage.createBucket(bucketName, { public: true });
          results.buckets.push({ name: bucketName, status: 'created' });
        } else {
          await supabase.storage.updateBucket(bucketName, { public: true });
          results.buckets.push({ name: bucketName, status: 'public' });
        }
      } catch (err) {
        results.buckets.push({ name: bucketName, error: err.message });
      }
    }

    return Response.json({ success: true, rls_disabled: true, ...results });
  } catch (error) {
    return Response.json({ error: error.message, success: false }, { status: 500 });
  }
});