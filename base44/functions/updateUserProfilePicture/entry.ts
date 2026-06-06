import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Unauthorized: Admin access required' }, { status: 403 });
    }

    const { userId, profilePictureUrl } = await req.json();

    if (!userId || !profilePictureUrl) {
      return Response.json({ error: 'Missing userId or profilePictureUrl' }, { status: 400 });
    }

    await base44.asServiceRole.entities.User.update(userId, {
      profile_picture_url: profilePictureUrl,
    });

    return Response.json({ success: true, userId, profilePictureUrl });
  } catch (error) {
    console.error('Error updating user profile picture:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});