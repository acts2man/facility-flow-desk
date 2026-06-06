/**
 * snoozeFollowUp
 *
 * Server-side enforcement of the snooze ladder for a NoteFollowUp.
 *
 * Ladder (snooze_count is the count BEFORE this attempt):
 *   0->1, 1->2, 2->3 : allowed
 *   3->4             : allowed AND notifies the note author (SystemAlert + email),
 *                      sets escalation_notified = true
 *   4->5             : BLOCKED unless manager_approval_granted === true (then allowed once)
 *   5+               : never allowed
 *
 * Helpers (canAccessNoteType, nextSnoozeState) are inline-copied per the Deno
 * no-cross-import rule. Keep in sync with src/lib/permissions.js and
 * src/lib/snoozeLadder.js.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── inline copy: NOTE_TYPE_MATRIX + canAccessNoteType (src/lib/permissions.js) ──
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

// ── inline copy: nextSnoozeState (src/lib/snoozeLadder.js) ──
function nextSnoozeState(count, approvalGranted = false) {
  const c = Number(count) || 0;
  if (c <= 2) return { allowed: true, notifiesAuthor: false, requiresApproval: false, reason: "normal" };
  if (c === 3) return { allowed: true, notifiesAuthor: true, requiresApproval: false, reason: "notify_author" };
  if (c === 4) {
    if (approvalGranted) return { allowed: true, notifiesAuthor: false, requiresApproval: false, reason: "approved" };
    return { allowed: false, notifiesAuthor: false, requiresApproval: true, reason: "needs_manager_approval" };
  }
  return { allowed: false, notifiesAuthor: false, requiresApproval: false, reason: "max_reached" };
}

// ── resolve a user's functional role from FunctionalAssignment ──
async function resolveFunctionalRole(base44, userId) {
  if (!userId) return null;
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_id: userId });
    return fa?.[0]?.assigned_role ?? null;
  } catch {
    return null;
  }
}

const VALID_REASONS = new Set([
  "waiting_external", "waiting_internal", "resident_situation_changed", "other",
]);

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Not authenticated' }, { status: 401 });

    const body = await req.json();
    const { follow_up_id, new_due_date, reason_code, reason_text } = body || {};

    if (!follow_up_id) return Response.json({ error: 'follow_up_id required' }, { status: 400 });
    if (!new_due_date) return Response.json({ error: 'new_due_date required' }, { status: 400 });
    if (!reason_code || !VALID_REASONS.has(reason_code)) {
      return Response.json({ error: 'valid reason_code required' }, { status: 400 });
    }
    if (reason_code === 'other' && !String(reason_text || '').trim()) {
      return Response.json({ error: 'reason_text required when reason_code is "other"' }, { status: 400 });
    }

    const followUp = await base44.asServiceRole.entities.NoteFollowUp.filter({ id: follow_up_id }).then(r => r[0]);
    if (!followUp) return Response.json({ error: 'Follow-up not found' }, { status: 404 });
    if (followUp.deleted_at) return Response.json({ error: 'Follow-up is deleted' }, { status: 409 });
    if (followUp.status !== 'open') return Response.json({ error: `Follow-up is ${followUp.status}` }, { status: 409 });

    // Gate: acting user must have access to the parent note's type.
    const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: followUp.note_id }).then(r => r[0]);
    if (!note) return Response.json({ error: 'Parent note not found' }, { status: 404 });
    const actingRole = await resolveFunctionalRole(base44, user.id);
    if (!canAccessNoteType(actingRole, note.note_type)) {
      return Response.json({ error: 'Forbidden: no access to this note type' }, { status: 403 });
    }

    const state = nextSnoozeState(followUp.snooze_count || 0, !!followUp.manager_approval_granted);
    if (!state.allowed) {
      if (state.requiresApproval) {
        return Response.json({ error: 'manager_approval_required', requiresApproval: true }, { status: 409 });
      }
      return Response.json({ error: 'max_snoozes_reached', maxReached: true }, { status: 409 });
    }

    const nowIso = new Date().toISOString();
    const previousDue = followUp.due_date;
    const newCount = (followUp.snooze_count || 0) + 1;
    const historyEntry = {
      event_type: 'snooze',
      snoozed_at: nowIso,
      snoozed_by: user.id,
      previous_due_date: previousDue,
      new_due_date,
      reason_code,
      reason_text: reason_text || '',
    };
    const updates = {
      due_date: new_due_date,
      snooze_count: newCount,
      snooze_history: [...(followUp.snooze_history || []), historyEntry],
    };
    if (state.notifiesAuthor) updates.escalation_notified = true;

    // The due date moved — dismiss any active alert for this follow-up so it
    // regenerates on the new due date (spec #13).
    if (followUp.active_alert_id) {
      try {
        await base44.asServiceRole.entities.ResidentAlert.update(followUp.active_alert_id, {
          is_active: false, end_date: nowIso.slice(0, 10),
        });
      } catch (_) { /* non-blocking */ }
      updates.active_alert_id = null;
    }

    await base44.asServiceRole.entities.NoteFollowUp.update(follow_up_id, updates);

    // Snooze #4 (3->4): notify the note author.
    if (state.notifiesAuthor && note.author_user_id) {
      const author = await base44.asServiceRole.entities.User.filter({ id: note.author_user_id }).then(r => r[0]).catch(() => null);
      const actionUrl = `/residents/${followUp.resident_id}?tab=notes&note=${followUp.note_id}`;
      try {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'notes',
          alert_type: 'follow_up_snooze_escalation',
          severity: 'warning',
          resident_id: followUp.resident_id,
          llc_id: followUp.llc_id || null,
          assigned_to_user_id: note.author_user_id,
          triggered_at: nowIso,
          triggered_by_action: 'snoozeFollowUp',
          title: 'Follow-up snoozed 4 times',
          description: `A follow-up on your note has been snoozed ${newCount} times (now due ${new_due_date}). One more snooze will require manager approval.`,
          action_url: actionUrl,
          context_key: `followup_snooze_escalation_${follow_up_id}`,
          source_entity_type: 'NoteFollowUp',
          source_entity_id: follow_up_id,
        });
      } catch (_) { /* non-blocking */ }
      if (author?.email) {
        try {
          await base44.asServiceRole.integrations.Core.SendEmail({
            to: author.email,
            subject: 'Your note follow-up has been snoozed again',
            body: `A follow-up tied to your note has now been snoozed ${newCount} times and is due ${new_due_date}.\n\nReason: ${reason_code}${reason_text ? ` — ${reason_text}` : ''}\n\nOne more snooze will require manager approval.\n\nView: ${actionUrl}`,
          });
        } catch (_) { /* non-blocking */ }
      }
    }

    return Response.json({
      success: true,
      snooze_count: newCount,
      notified_author: !!state.notifiesAuthor,
      new_due_date,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
