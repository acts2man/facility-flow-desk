/**
 * completeFollowUp
 *
 * Marks a NoteFollowUp completed, records the completion reply, appends a reply
 * entry to the parent note's thread (visible to anyone with read access on the
 * note's type), and dismisses any active resident alert raised for this follow-up.
 *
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
    const { follow_up_id, completion_reply } = body || {};
    if (!follow_up_id) return Response.json({ error: 'follow_up_id required' }, { status: 400 });

    const followUp = await base44.asServiceRole.entities.NoteFollowUp.filter({ id: follow_up_id }).then(r => r[0]);
    if (!followUp) return Response.json({ error: 'Follow-up not found' }, { status: 404 });
    if (followUp.deleted_at) return Response.json({ error: 'Follow-up is deleted' }, { status: 409 });
    if (followUp.status === 'completed') return Response.json({ success: true, alreadyCompleted: true });

    const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: followUp.note_id }).then(r => r[0]);
    if (!note) return Response.json({ error: 'Parent note not found' }, { status: 404 });

    const actingRole = await resolveFunctionalRole(base44, user.id);
    if (!canAccessNoteType(actingRole, note.note_type)) {
      return Response.json({ error: 'Forbidden: no access to this note type' }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    const reply = String(completion_reply || '').trim();

    await base44.asServiceRole.entities.NoteFollowUp.update(follow_up_id, {
      status: 'completed',
      completed_at: nowIso,
      completed_by_user_id: user.id,
      completion_reply: reply || null,
    });

    // Append a completion entry to the note thread.
    const threadEntry = {
      author_user_id: user.id,
      author_role: actingRole || null,
      body: reply,
      created_at: nowIso,
      kind: 'completion',
    };
    await base44.asServiceRole.entities.ResidentNote.update(followUp.note_id, {
      thread: [...(note.thread || []), threadEntry],
    });

    // Dismiss any active resident alert for this follow-up.
    if (followUp.active_alert_id) {
      try {
        await base44.asServiceRole.entities.ResidentAlert.update(followUp.active_alert_id, {
          is_active: false, end_date: nowIso.slice(0, 10),
        });
      } catch (_) { /* non-blocking */ }
    }

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
