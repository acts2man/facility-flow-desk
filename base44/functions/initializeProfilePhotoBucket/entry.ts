import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Check if bucket exists, if not create it
    const { data: buckets, error: listError } = await supabase.storage.listBuckets();

    if (listError) {
      throw new Error(`Failed to list buckets: ${listError.message}`);
    }

    const bucketExists = buckets.some(b => b.name === 'Profile Photos');

    if (!bucketExists) {
      const { error: createError } = await supabase.storage.createBucket('Profile Photos', {
        public: false,
      });

      if (createError) {
        throw new Error(`Failed to create bucket: ${createError.message}`);
      }
    }

    return Response.json({ success: true, message: 'Profile Photos bucket ready' });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});