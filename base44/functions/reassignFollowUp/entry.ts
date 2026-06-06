/**
 * reassignFollowUp
 *
 * Reassigns a NoteFollowUp to a different user. The snooze counter is NOT reset.
 * The reassignment is recorded in snooze_history as a "reassigned" event. The new
 * assignee is notified (SystemAlert only — no email, to avoid noise). Any active
 * alert for this follow-up is dismissed so it regenerates for the new assignee.
 *
 * The new assignee MUST have READ access to the parent note's type.
 * canAccessNoteType is inline-copied per the Deno no-cross-import rule.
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
async function resolveFunctionalRole(base44, userId) {
  if (!userId) return null;
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_id: userId });
    return fa?.[0]?.assigned_role ?? null;
  } catch { return null; }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Not authenticated' }, { status: 401 });

    const body = await req.json();
    const { follow_up_id, new_assignee_user_id } = body || {};
    if (!follow_up_id) return Response.json({ error: 'follow_up_id required' }, { status: 400 });
    if (!new_assignee_user_id) return Response.json({ error: 'new_assignee_user_id required' }, { status: 400 });

    const followUp = await base44.asServiceRole.entities.NoteFollowUp.filter({ id: follow_up_id }).then(r => r[0]);
    if (!followUp) return Response.json({ error: 'Follow-up not found' }, { status: 404 });
    if (followUp.deleted_at) return Response.json({ error: 'Follow-up is deleted' }, { status: 409 });
    if (followUp.status !== 'open') return Response.json({ error: `Follow-up is ${followUp.status}` }, { status: 409 });

    const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: followUp.note_id }).then(r => r[0]);
    if (!note) return Response.json({ error: 'Parent note not found' }, { status: 404 });

    // Acting user must have access to the note type.
    const actingRole = await resolveFunctionalRole(base44, user.id);
    if (!canAccessNoteType(actingRole, note.note_type)) {
      return Response.json({ error: 'Forbidden: no access to this note type' }, { status: 403 });
    }

    // New assignee must have READ access to the note type.
    const newAssigneeRole = await resolveFunctionalRole(base44, new_assignee_user_id);
    if (!canAccessNoteType(newAssigneeRole, note.note_type)) {
      return Response.json({ error: 'New assignee lacks read access to this note type' }, { status: 422 });
    }

    const nowIso = new Date().toISOString();
    const previousAssignee = followUp.assigned_to_user_id;
    const historyEntry = {
      event_type: 'reassigned',
      snoozed_at: nowIso,
      snoozed_by: user.id,
      previous_assignee_user_id: previousAssignee,
      new_assignee_user_id,
    };

    const updates = {
      assigned_to_user_id: new_assignee_user_id,
      snooze_history: [...(followUp.snooze_history || []), historyEntry],
    };

    // Dismiss active alert (will regenerate for the new assignee on the due date).
    if (followUp.active_alert_id) {
      try {
        await base44.asServiceRole.entities.ResidentAlert.update(followUp.active_alert_id, {
          is_active: false, end_date: nowIso.slice(0, 10),
        });
      } catch (_) { /* non-blocking */ }
      updates.active_alert_id = null;
    }

    await base44.asServiceRole.entities.NoteFollowUp.update(follow_up_id, updates);

    // Notify the new assignee — SystemAlert only.
    const actionUrl = `/residents/${followUp.resident_id}?tab=notes&note=${followUp.note_id}`;
    try {
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'notes',
        alert_type: 'follow_up_reassigned',
        severity: 'info',
        resident_id: followUp.resident_id,
        llc_id: followUp.llc_id || null,
        assigned_to_user_id: new_assignee_user_id,
        triggered_at: nowIso,
        triggered_by_action: 'reassignFollowUp',
        title: 'A follow-up was assigned to you',
        description: `A note follow-up (due ${followUp.due_date}) has been reassigned to you.`,
        action_url: actionUrl,
        context_key: `followup_reassigned_${follow_up_id}_${new_assignee_user_id}`,
        source_entity_type: 'NoteFollowUp',
        source_entity_id: follow_up_id,
      });
    } catch (_) { /* non-blocking */ }

    return Response.json({ success: true, new_assignee_user_id });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
