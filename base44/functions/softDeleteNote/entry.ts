/**
 * softDeleteNote
 *
 * Soft-deletes a ResidentNote (sets deleted_at; never a hard delete). Enforces the
 * deletion policy server-side:
 *   - The author may soft-delete their own note within 1 hour of creation.
 *   - After 1 hour, only app_manager and executive_director may soft-delete.
 *   - Caregivers are bound by the same 1-hour author window (no special case).
 *
 * Open follow-ups on the note are cancelled and their active alerts dismissed.
 *
 * canAccessNoteType + canSoftDeleteNote are inline-copied (Deno no-cross-import).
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

const ONE_HOUR_MS = 60 * 60 * 1000;
// Inline copy of canSoftDeleteNote (mirrors src/lib/notesAccess.js).
function canSoftDeleteNote(role, note, userId, nowMs) {
  const isAuthor = !!note.author_user_id && note.author_user_id === userId;
  const createdMs = note.created_date ? new Date(note.created_date).getTime() : 0;
  const withinWindow = createdMs > 0 && (nowMs - createdMs) <= ONE_HOUR_MS;
  if (isAuthor && withinWindow) return true;
  if (role === 'app_manager' || role === 'executive_director') return true;
  return false;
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
    const { note_id, reason } = body || {};
    if (!note_id) return Response.json({ error: 'note_id required' }, { status: 400 });

    const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: note_id }).then(r => r[0]);
    if (!note) return Response.json({ error: 'Note not found' }, { status: 404 });
    if (note.deleted_at) return Response.json({ success: true, alreadyDeleted: true });

    const actingRole = await resolveFunctionalRole(base44, user.id);
    if (!canAccessNoteType(actingRole, note.note_type)) {
      return Response.json({ error: 'Forbidden: no access to this note type' }, { status: 403 });
    }

    if (!canSoftDeleteNote(actingRole, note, user.id, Date.now())) {
      return Response.json({ error: 'Forbidden: outside author window and not a privileged role' }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    // TODO(deletedNoteAudit): when the dedicated audit entity lands, also write an
    // immutable audit row here (who/when/why + a snapshot of the note body).
    await base44.asServiceRole.entities.ResidentNote.update(note_id, {
      deleted_at: nowIso,
      deleted_by_user_id: user.id,
      deletion_reason: reason ? String(reason) : null,
    });

    // Cancel open follow-ups on this note and dismiss their alerts.
    const followUps = await base44.asServiceRole.entities.NoteFollowUp.filter({ note_id }).catch(() => []);
    for (const fu of (followUps || [])) {
      if (fu.status !== 'open' || fu.deleted_at) continue;
      await base44.asServiceRole.entities.NoteFollowUp.update(fu.id, { status: 'cancelled' }).catch(() => {});
      if (fu.active_alert_id) {
        await base44.asServiceRole.entities.ResidentAlert.update(fu.active_alert_id, {
          is_active: false, end_date: nowIso.slice(0, 10),
        }).catch(() => {});
      }
    }

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
