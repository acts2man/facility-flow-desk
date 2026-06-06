import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { matches } = await req.json();

    if (!matches || matches.length === 0) {
      return Response.json({ error: 'No matches provided' }, { status: 400 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase not configured' }, { status: 500 });
    }

    const results = {
      updated: [],
      errors: [],
    };

    for (const { filename, residentId } of matches) {
      try {
        // Store just the filename (not the full URL) so we can generate fresh signed URLs later
        const resident = await base44.entities.Resident.get(residentId);
        await base44.entities.Resident.update(residentId, {
          photo_url: filename,
        });

        results.updated.push({
          residentName: `${resident.first_name} ${resident.last_name}`,
          filename,
        });
      } catch (err) {
        results.errors.push({
          filename,
          error: err.message,
        });
      }
    }

    return Response.json(results);
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});