/**
 * syncFollowUpAlerts  (scheduled — run daily, Pacific time)
 *
 * On a follow-up's due date (not before), writes a ResidentAlert row so it
 * surfaces in the resident's Alerts tab as a "today's actionable item". Future-
 * dated follow-ups are NOT pre-populated (the dashboard widget owns the general
 * "what's on my plate" surface, per spec #13).
 *
 * Idempotent: a follow-up that already has an active_alert_id is skipped; a
 * matching active ResidentAlert (source_follow_up_id) is also treated as existing.
 *
 * Auto-dismissal of alerts on completion / reassignment / snooze is handled in
 * those functions (they deactivate the linked ResidentAlert).
 *
 * Gate: admin user OR scheduled (no authenticated user) context.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function ptToday() {
  // YYYY-MM-DD in America/Los_Angeles
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const today = ptToday();
    const nowIso = new Date().toISOString();

    const stats = { scanned: 0, raised: 0, skipped_existing: 0, not_due: 0 };

    // All open, non-deleted follow-ups.
    const openFollowUps = await base44.asServiceRole.entities.NoteFollowUp
      .filter({ status: 'open' }, '-due_date', 5000)
      .catch(() => []);

    for (const fu of openFollowUps) {
      stats.scanned++;
      if (fu.deleted_at) { continue; }
      // Only on/after the due date.
      if (!fu.due_date || fu.due_date > today) { stats.not_due++; continue; }
      if (fu.active_alert_id) { stats.skipped_existing++; continue; }

      // Dedup: existing active alert already tied to this follow-up?
      const existing = await base44.asServiceRole.entities.ResidentAlert
        .filter({ source_follow_up_id: fu.id, is_active: true }).catch(() => []);
      if (existing && existing.length > 0) {
        // Backfill the link if missing, then skip.
        if (!fu.active_alert_id) {
          await base44.asServiceRole.entities.NoteFollowUp.update(fu.id, { active_alert_id: existing[0].id }).catch(() => {});
        }
        stats.skipped_existing++;
        continue;
      }

      const note = await base44.asServiceRole.entities.ResidentNote.filter({ id: fu.note_id }).then(r => r[0]).catch(() => null);
      const excerpt = note?.body ? String(note.body).slice(0, 80) : 'Note follow-up';
      const actionUrl = `/residents/${fu.resident_id}?tab=notes&note=${fu.note_id}`;

      const alert = await base44.asServiceRole.entities.ResidentAlert.create({
        resident_id: fu.resident_id,
        alert_type: 'note_follow_up',
        label: 'Follow-up due',
        start_date: today,
        is_active: true,
        notes: excerpt,
        source_follow_up_id: fu.id,
        action_url: actionUrl,
      });
      await base44.asServiceRole.entities.NoteFollowUp.update(fu.id, { active_alert_id: alert.id });
      stats.raised++;
    }

    return Response.json({ success: true, today, stats, ran_at: nowIso });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
