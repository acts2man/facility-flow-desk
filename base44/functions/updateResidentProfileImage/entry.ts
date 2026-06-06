import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { residentId, profileImageUrl } = await req.json();

    if (!residentId || !profileImageUrl) {
      return Response.json({ error: 'Missing residentId or profileImageUrl' }, { status: 400 });
    }

    console.log('Updating resident:', residentId, 'with image:', profileImageUrl);
    const result = await base44.asServiceRole.entities.Resident.update(residentId, { profile_image_url: profileImageUrl });
    console.log('Update result:', result);

    return Response.json({ success: true, residentId, profileImageUrl });
  } catch (error) {
    console.error('Update error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});