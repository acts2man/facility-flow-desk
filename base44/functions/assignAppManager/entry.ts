import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const email = user.email;

    // Check if assignment exists
    const existing = await base44.entities.FunctionalAssignment.filter({ user_email: email });
    const assignment = existing?.length > 0 ? existing[0] : null;

    if (assignment) {
      // Update existing
      await base44.entities.FunctionalAssignment.update(assignment.id, { assigned_role: 'app_manager' });
    } else {
      // Create new
      await base44.entities.FunctionalAssignment.create({
        user_email: email,
        assigned_role: 'app_manager',
        care_home_id: 'system'
      });
    }

    return Response.json({ success: true, message: `${email} assigned as app_manager` });
  } catch (error) {
    console.error('Error assigning app_manager role:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});