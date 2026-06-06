import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json(
        { error: 'Unauthorized: Admin access required' },
        { status: 403 }
      );
    }

    const { userId, firstName, lastName, fullName: fullNameOverride } = await req.json();

    if (!userId || !firstName || !lastName) {
      return Response.json(
        { error: 'Missing required fields: userId, firstName, lastName' },
        { status: 400 }
      );
    }

    const fullName = fullNameOverride?.trim() || `${firstName.trim()} ${lastName.trim()}`;

    // Update both the entity fields AND the platform-level full_name via auth
    await base44.asServiceRole.entities.User.update(userId, {
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      full_name: fullName,
      display_name: fullName,
    });

    return Response.json({
      success: true,
      message: 'Name updated successfully',
      userId,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      fullName
    });
  } catch (error) {
    console.error('Error updating user name:', error);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});