import { createClient } from 'npm:@supabase/supabase-js@2.39.3';

Deno.serve(async (req) => {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { files } = await req.json();

    if (!files || files.length === 0) {
      return Response.json({ error: 'No files provided' }, { status: 400 });
    }

    const results = [];

    for (const file of files) {
      try {
        const { care_home_slug, file_name, original_url, storage_path } = file;

        // Fetch the file from the original URL
        const fileResponse = await fetch(original_url);
        if (!fileResponse.ok) throw new Error(`Failed to fetch ${original_url}`);

        const fileData = await fileResponse.arrayBuffer();

        // Upload to Supabase with the organized path
        const { data, error } = await supabase.storage
          .from('care-homes')
          .upload(storage_path, fileData, { upsert: true });

        if (error) {
          results.push({
            file_name,
            status: 'error',
            message: error.message,
          });
          continue;
        }

        // Get the public URL
        const { data: publicUrlData } = supabase.storage
          .from('care-homes')
          .getPublicUrl(storage_path);

        results.push({
          file_name,
          status: 'success',
          supabase_url: publicUrlData.publicUrl,
          storage_path,
        });
      } catch (error) {
        results.push({
          file_name: file.file_name,
          status: 'error',
          message: error.message,
        });
      }
    }

    return Response.json({ results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});