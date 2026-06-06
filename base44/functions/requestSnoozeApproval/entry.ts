/**
 * requestSnoozeApproval
 *
 * Creates a ManagerApprovalRequest when a follow-up has hit the snooze ceiling
 * (snooze_count === 4 and not yet approved). Routes a notification to the mapped
 * manager (SystemAlert + email, time-sensitive). Only ONE outstanding request per
 * follow-up is allowed (idempotent).
 *
 * managerRoleFor + canAccessNoteType are inline-copied (Deno no-cross-import rule).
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
function canAccessNoteType(role, noteType) {
  const allowed = NOTE_TYPE_MATRIX[role];
  if (!allowed) return false;
  return allowed.includes(noteType);
}
function managerRoleFor(assigneeRole) {
  switch (assigneeRole) {
    case "accounting_manager": return "executive_director";
    case "accounting": return "accounting_manager";
    case "home_admin": return "home_director";
    case "home_director": return "executive_director";
    case "office_manager": return "executive_director";
    case "resident_services_coordinator": return "executive_director";
    case "executive_director": return "app_manager";
    case "caregiver": return "home_admin";
    default: return "executive_director";
  }
}
async function resolveFunctionalRole(base44, userId) {
  if (!userId) return null;
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_id: userId });
    return fa?.[0]?.assigned_role ?? null;
  } catch { return null; }
}
async function findUserByRole(base44, role) {
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ assigned_role: role });
    const uid = fa?.[0]?.user_id;
    if (!uid) return null;
    return await base44.asServiceRole.entities.User.filter({ id: uid }).then(r => r[0]).catch(() => null);
  } catch { return null; }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Not authenticated' }, { status: 401 });

    const body = await req.json();
    const { follow_up_id } = body || {};
    if (!follow_up_id) return Response.json({ error: 'follow_up_id required' }, { status: 400 });

    const followUp = await base44.asServiceRole.entities.NoteFollowUp.filter({ id: follow_up_id }).then(r => r[0]);
    if (!followUp) return Response.json({ error: 'Follow-up not found' }, { status: 404 });
    if (followUp.deleted_at) return Response.json({ error: 'Follow-up is deleted' }, { status: 409 });
    if (followUp.status !== 'open') return Response.json({ error: `Follow-up is ${followUp.status}` }, { status: 409 });

    const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: followUp.note_id }).then(r => r[0]);
    if (!note) return Response.json({ error: 'Parent note not found' }, { status: 404 });

    const actingRole = await resolveFunctionalRole(base44, user.id);
    if (!canAccessNoteType(actingRole, note.note_type)) {
      return Response.json({ error: 'Forbidden: no access to this note type' }, { status: 403 });
    }

    // Only valid at the ceiling: snooze_count === 4 and not already approved.
    if ((followUp.snooze_count || 0) !== 4 || followUp.manager_approval_granted) {
      return Response.json({ error: 'Approval not applicable at this snooze stage' }, { status: 409 });
    }

    // One outstanding request per follow-up.
    const existing = await base44.asServiceRole.entities.ManagerApprovalRequest
      .filter({ follow_up_id }).catch(() => []);
    const live = (existing || []).find(r => r.status === 'pending' || r.status === 'granted');
    if (live) {
      return Response.json({ success: true, request_id: live.id, status: live.status, alreadyExists: true });
    }

    const assigneeRole = await resolveFunctionalRole(base44, followUp.assigned_to_user_id);
    const managerRole = managerRoleFor(assigneeRole);
    let manager = await findUserByRole(base44, managerRole);
    let resolvedManagerRole = managerRole;
    if (!manager) {
      manager = await findUserByRole(base44, 'executive_director');
      resolvedManagerRole = 'executive_director';
    }

    const nowIso = new Date().toISOString();
    const request = await base44.asServiceRole.entities.ManagerApprovalRequest.create({
      follow_up_id,
      resident_id: followUp.resident_id,
      llc_id: followUp.llc_id || null,
      requested_by_user_id: user.id,
      assignee_role: assigneeRole || null,
      manager_role: resolvedManagerRole,
      manager_user_id: manager?.id || null,
      status: 'pending',
    });

    const actionUrl = `/residents/${followUp.resident_id}?tab=notes&note=${followUp.note_id}`;
    try {
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'notes',
        alert_type: 'follow_up_snooze_approval_request',
        severity: 'warning',
        resident_id: followUp.resident_id,
        llc_id: followUp.llc_id || null,
        assigned_to_user_id: manager?.id || null,
        triggered_at: nowIso,
        triggered_by_action: 'requestSnoozeApproval',
        title: 'Snooze approval requested',
        description: `A follow-up has reached the snooze limit and needs your approval to snooze once more.`,
        action_url: actionUrl,
        context_key: `followup_snooze_approval_${follow_up_id}`,
        source_entity_type: 'ManagerApprovalRequest',
        source_entity_id: request.id,
      });
    } catch (_) { /* non-blocking */ }

    if (manager?.email) {
      try {
        await base44.asServiceRole.integrations.Core.SendEmail({
          to: manager.email,
          subject: 'Action needed: snooze approval request',
          body: `A note follow-up has reached the snooze limit. The assignee is requesting approval to snooze once more.\n\nReview and approve/deny: ${actionUrl}`,
        });
      } catch (_) { /* non-blocking */ }
    }

    return Response.json({ success: true, request_id: request.id, manager_user_id: manager?.id || null, manager_role: resolvedManagerRole });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
