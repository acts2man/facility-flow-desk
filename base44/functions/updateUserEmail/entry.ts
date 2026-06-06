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

    const { userId, newEmail } = await req.json();

    if (!userId || !newEmail) {
      return Response.json(
        { error: 'Missing required fields: userId, newEmail' },
        { status: 400 }
      );
    }

    // Get the user to update
    const targetUser = await base44.entities.User.list();
    const userToUpdate = targetUser.find(u => u.id === userId);

    if (!userToUpdate) {
      return Response.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Check if email is already in use
    const existingUsers = await base44.entities.User.list();
    const emailExists = existingUsers.some(
      u => u.email === newEmail && u.id !== userId
    );

    if (emailExists) {
      return Response.json(
        { error: 'Email already in use by another user' },
        { status: 400 }
      );
    }

    // Update user email in the User entity
    await base44.entities.User.update(userId, { email: newEmail });

    return Response.json({
      success: true,
      message: 'Email updated successfully',
      userId,
      newEmail
    });
  } catch (error) {
    console.error('Error updating user email:', error);
    return Response.json(
      { error: error.message },
      { status: 500 }
    );
  }
});