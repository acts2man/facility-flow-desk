import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Allow: platform admins always pass. Also allow specific functional roles.
    if (user.role !== 'admin') {
      const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: user.email });
      const functionalRole = assignments?.[0]?.assigned_role || null;
      const allowedRoles = ['app_manager', 'executive_director'];
      if (!allowedRoles.includes(functionalRole)) {
        return Response.json({ error: 'Forbidden' }, { status: 403 });
      }
    }

    const users = await base44.asServiceRole.entities.User.list('-created_date', 200);
    // Flatten data.* fields to top-level so the UI can read u.first_name, u.last_name, etc.
    const flattened = (users || []).map(u => ({
      ...u,
      first_name: u.first_name || u.data?.first_name || "",
      last_name: u.last_name || u.data?.last_name || "",
      display_name: u.display_name || u.data?.display_name || "",
      full_name: u.full_name || u.data?.full_name || "",
      role: u.role || u.data?.role || "user",
      is_active: u.is_active ?? u.data?.is_active ?? false,
      inbox_email: u.inbox_email || u.data?.inbox_email || "",
      department: u.department || u.data?.department || "",
      departments: u.departments || u.data?.departments || [],
      profile_completed: u.profile_completed ?? u.data?.profile_completed ?? false,
      profile_picture_url: u.profile_picture_url || u.data?.profile_picture_url || "",
      tab_access: u.tab_access || u.data?.tab_access || [],
    }));
    return Response.json({ users: flattened });
  } catch (error) {
    console.error('listAllUsers error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});