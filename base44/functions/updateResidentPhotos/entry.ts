import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.38.5';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Initialize Supabase client
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      return Response.json({ error: 'Supabase credentials not configured' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const { imageData } = await req.json();

    // Fetch all residents
    const residents = await base44.entities.Resident.list('', 1000);

    const results = {
      updated: [],
      notFound: [],
      errors: [],
    };

    // Process each image
    for (const { filename, imageUrl, fileBlob } of imageData) {
      try {
        // Extract first and last name from filename (remove extension and special chars)
        const cleanName = filename.replace(/\.[^.]+$/, '').trim();
        
        // Split name into parts (handles "FirstName LastName" or "FirstNameLastName" or "FirstName MiddleName LastName")
        const parts = cleanName.split(/[\s_-]+/).filter(p => p);
        if (parts.length < 2) {
          results.notFound.push({ filename, reason: 'Could not parse name from filename' });
          continue;
        }

        // Extract first and last name (account for middle names)
        const firstName = parts[0].toLowerCase();
        const lastName = parts[parts.length - 1].toLowerCase();

        // Find matching resident
        const resident = residents.find(r => 
          r.first_name?.toLowerCase() === firstName && 
          r.last_name?.toLowerCase() === lastName
        );

        if (!resident) {
          results.notFound.push({ filename, name: `${cleanName}` });
          continue;
        }

        // Fetch image from URL
        const imageResponse = await fetch(imageUrl);
        if (!imageResponse.ok) {
          throw new Error(`Failed to fetch image: ${imageResponse.statusText}`);
        }

        const imageBuffer = await imageResponse.arrayBuffer();
        const ext = filename.split('.').pop() || 'jpg';
        const storagePath = `resident-photos/${resident.id}-${Date.now()}.${ext}`;

        // Upload to Supabase Storage
        const { data, error } = await supabase.storage
          .from('resident-photos')
          .upload(storagePath, imageBuffer, {
            contentType: imageResponse.headers.get('content-type') || `image/${ext}`,
          });

        if (error) {
          throw new Error(`Supabase upload error: ${error.message}`);
        }

        // Get public URL
        const { data: publicUrl } = supabase.storage
          .from('resident-photos')
          .getPublicUrl(storagePath);

        // Update resident with new photo URL
        await base44.entities.Resident.update(resident.id, {
          photo_url: publicUrl.publicUrl,
        });

        results.updated.push({
          resident: `${resident.first_name} ${resident.last_name}`,
          photoUrl: publicUrl.publicUrl,
          storagePath,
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