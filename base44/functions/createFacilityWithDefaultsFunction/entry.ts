import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const data = await req.json();

    // Validate required fields
    if (!data.name || !data.telnyx_number) {
      return Response.json(
        { error: 'name and telnyx_number are required' },
        { status: 400 }
      );
    }

    // Create facility record in database
    const facility = await base44.asServiceRole.entities.Facility.create({
      name: data.name,
      telnyx_number: data.telnyx_number,
      placement_number: data.placement_number || null,
      home_number: data.home_number || null,
      welcome_audio_url: data.welcome_audio_url || null,
      invalid_option_audio_url: data.invalid_option_audio_url || null,
    });

    return Response.json({ success: true, facility });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});