import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();

  if (user?.role !== 'admin') {
    return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL'),
    Deno.env.get('SUPABASE_KEY')
  );

  // Create the bucket — public: false means signed URLs are required
  const { data, error } = await supabase.storage.createBucket('email-attachments', {
    public: false,
    allowedMimeTypes: null,
    fileSizeLimit: null,
  });

  if (error) {
    if (error.message?.includes('already exists')) {
      return Response.json({ status: 'already_exists', message: 'Bucket email-attachments already exists (private).' });
    }
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({
    status: 'created',
    message: 'Bucket email-attachments created successfully.',
    public: false,
    data,
  });
});