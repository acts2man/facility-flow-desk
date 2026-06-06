/**
 * listAssignableNoteUsers
 *
 * Returns active users with their functional role, for the Notes follow-up
 * assignee dropdown. Unlike listAllUsers (admin/app_manager/ED only), this is
 * callable by any role that has resident-note access, because every note author
 * needs to pick an assignee.
 *
 * The CLIENT filters this list by read-access on the selected note_type via
 * usersWithReadAccess(); this function just supplies id, name, email, and
 * functional_role. Returns minimal fields only (no SSN/PII beyond name/email).
 *
 * NOTE_TYPE_MATRIX is inline-copied per the Deno no-cross-import rule.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const NOTE_TYPE_MATRIX = {
  caregiver: ["care"],
  placement_agent: [],
  accounting_manager: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  home_admin: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  home_director: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  office_manager: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  executive_director: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  app_manager: ["care", "billing_general", "billing_collections", "administrative", "internal"],
  resident_services_coordinator: ["care", "billing_general", "billing_collections", "administrative", "internal"],
};
function hasAnyNoteAccess(role) {
  const allowed = NOTE_TYPE_MATRIX[role];
  return !!allowed && allowed.length > 0;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Caller must have some note access (or be platform admin).
    let callerRole = null;
    try {
      const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: user.email });
      callerRole = fa?.[0]?.assigned_role || null;
    } catch (_) { /* ignore */ }
    if (user.role !== 'admin' && !hasAnyNoteAccess(callerRole)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Build email -> functional role map from FunctionalAssignment.
    const assignments = await base44.asServiceRole.entities.FunctionalAssignment.list('-created_date', 2000).catch(() => []);
    const roleByEmail = {};
    for (const a of (assignments || [])) {
      if (a.user_email && !roleByEmail[a.user_email]) roleByEmail[a.user_email] = a.assigned_role || null;
    }

    const users = await base44.asServiceRole.entities.User.list('-created_date', 500);
    const result = (users || [])
      .map(u => {
        const email = u.email || u.data?.email || "";
        const first = u.first_name || u.data?.first_name || "";
        const last = u.last_name || u.data?.last_name || "";
        const full = u.full_name || u.data?.full_name || `${first} ${last}`.trim();
        const isActive = u.is_active ?? u.data?.is_active ?? false;
        return {
          id: u.id,
          email,
          full_name: full,
          functional_role: roleByEmail[email] || null,
          is_active: isActive,
        };
      })
      // Only active users who have at least some note access can be assignees.
      .filter(u => u.is_active && hasAnyNoteAccess(u.functional_role));

    return Response.json({ users: result });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
