// Timecard reject flow — orchestrates a single reviewer rejection.
//
// One user action (reject with a comment) fans out to THREE effects:
//   1. Write the rejection onto the timecard (status='rejected' + reviewer-side
//      rejection_note / rejected_by / rejected_at). This is DISTINCT from
//      timecard.dispute_note, which is the caregiver's side — never reused here.
//   2. Email the caregiver at staff.contact_email through the SAME shared Resend
//      sender the rest of the app uses (the `crm-send-messages` edge function,
//      invoked as base44.functions.invoke('crmSendMessage', …)). We add no new
//      edge function and no sandbox bypass — sandbox redirect applies for free.
//   3. Create a follow-up `task` assigned to the rejecting reviewer, due
//      tomorrow, linked back to the timecard.
//
// HARD RULE — ~34 active staff have no contact_email. A missing address must
// NEVER fail the rejection: we still write the rejection and still create the
// task; we simply skip the email and flag the task title "(NO EMAIL)". The email
// send itself is best-effort — a Resend hiccup is swallowed, never blocking the
// rejection or the task.

import { base44 } from '@/api/base44Client';
import { fmtDate, addDaysISO } from '@/lib/timesheetsData';
import { todayLA } from '@/lib/dateLA';

// Verified sending identity on the sacseniorcarecrm.com domain (same domain the
// department + task senders use). Sandbox redirect still applies on top of this.
const FROM_EMAIL = 'support@sacseniorcarecrm.com';
const FROM_NAME = 'Sacramento Senior Care — Timesheets';
const REPLY_TO = 'support@inbox.sacseniorcarecrm.com';

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function linesToHtml(lines) {
  return lines.map((l) => `<p>${esc(l).replace(/\n/g, '<br/>')}</p>`).join('\n');
}
function firstNameOf(fullName) {
  const n = String(fullName || '').trim();
  return n ? n.split(/\s+/)[0] : 'there';
}

// Hidden per-timecard thread, idempotent on external_thread_key. Exists ONLY so
// crm-send-messages logs the send to communication_message (it only logs when a
// thread_id is supplied). inbox_type='timecard' is a non-inbox value no
// personal/team/internal inbox query matches, so it never surfaces in the CRM
// inbox. Best-effort: a failure here just means the email sends unlogged.
async function getOrCreateTimecardThread(tc, subject) {
  const external_thread_key = `timecard_reject_${tc.id}`;
  try {
    const existing = await base44.entities.CommunicationThread.filter({ external_thread_key });
    if (Array.isArray(existing) && existing.length > 0) return existing[0];
  } catch (e) {
    console.warn('[timecardReject] thread lookup failed', e);
  }
  return base44.entities.CommunicationThread.create({
    external_thread_key,
    inbox_type: 'timecard', // non-inbox type → invisible in every inbox query
    source_channel: 'system',
    subject,
    status: 'open',
    last_message_at: new Date().toISOString(),
  });
}

// Resolve the caregiver's email. Prefers the value already on the screen row
// (loadPeriod carries caregiverEmail); falls back to a staff lookup only if the
// row didn't carry it. Returns a trimmed non-empty string, or null.
async function resolveCaregiverEmail(row, staffId) {
  const fromRow = typeof row?.caregiverEmail === 'string' ? row.caregiverEmail.trim() : '';
  if (fromRow) return fromRow;
  if (row && 'caregiverEmail' in row) return null; // row explicitly says no email
  if (!staffId) return null;
  try {
    const rows = await base44.entities.Staff.filter({ id: staffId });
    const s = Array.isArray(rows) ? rows[0] : null;
    const e = (s?.contact_email || '').trim();
    return e || null;
  } catch (e) {
    console.warn('[timecardReject] staff email lookup failed', e);
    return null;
  }
}

/**
 * Reject one timecard with a required reviewer comment.
 *
 * @param opts.tc       the timecard row (id, staff_id, facility_id, work_date)
 * @param opts.row      the screen row (caregiverName, caregiverEmail, homeName,
 *                      workDate, facilityId) — optional but preferred
 * @param opts.comment  the reviewer's rejection comment (REQUIRED, non-empty)
 * @param opts.user     the rejecting user (user.id = user_profile.id)
 * @returns {Promise<{emailed: boolean, taskId: string|null}>}
 */
export async function rejectTimecard({ tc, row, comment, user }) {
  const note = String(comment || '').trim();
  if (!note) throw new Error('A rejection comment is required.');
  if (!tc?.id) throw new Error('Missing timecard to reject.');

  const nowIso = new Date().toISOString();

  // 1. Write the rejection onto the timecard (reviewer-side fields only).
  await base44.entities.Timecard.update(tc.id, {
    status: 'rejected',
    rejection_note: note,
    rejected_by: user?.id || null,
    rejected_at: nowIso,
  });

  const staffName = row?.caregiverName || 'Caregiver';
  const homeName = row?.homeName || 'the home';
  const workDateLabel = fmtDate(row?.workDate || tc.work_date);
  const caregiverEmail = await resolveCaregiverEmail(row, tc.staff_id);
  const emailed = !!caregiverEmail;

  // 2. Email the caregiver — only when we have an address. Best-effort: never
  //    let an email problem surface to (or undo) the rejection.
  if (emailed) {
    try {
      const subject = `Timesheet returned — ${workDateLabel}`;
      const lines = [
        `Hi ${firstNameOf(staffName)},`,
        `Your timesheet for ${workDateLabel} at ${homeName} was returned by the office and needs a correction.`,
        `Reviewer's comment:`,
        note,
        `Please correct your ${workDateLabel} timesheet and resubmit it.`,
      ];
      let threadId = null;
      try {
        const thread = await getOrCreateTimecardThread(tc, subject);
        threadId = thread?.id || null;
      } catch (e) {
        console.warn('[timecardReject] thread getOrCreate failed; sending unlogged', e);
      }
      await base44.functions.invoke('crmSendMessage', {
        type: 'email',
        to_email: caregiverEmail,
        from_email: FROM_EMAIL,
        from_display_name: FROM_NAME,
        reply_to_email: REPLY_TO,
        thread_id: threadId || undefined,
        conversation_id: threadId || undefined,
        subject,
        text: lines.join('\n\n'),
        body_html: linesToHtml(lines),
      });
    } catch (e) {
      console.warn('[timecardReject] caregiver email failed (non-blocking)', e);
    }
  }

  // 3. Follow-up task for the rejecting reviewer (assigned_to = assigned_by).
  //    Created whether or not the caregiver was emailed; title flags NO EMAIL so
  //    the reviewer knows they must reach the caregiver directly.
  const flag = emailed ? '' : ' (NO EMAIL)';
  const title = `Follow up${flag}: revised timesheet — ${staffName} ${workDateLabel}`;
  const acceptance = emailed
    ? `${staffName} was emailed to correct and resubmit their ${workDateLabel} timesheet. Confirm the corrected timecard is resubmitted, then re-review it.`
    : `No email on file for ${staffName} — contact them directly about the returned ${workDateLabel} timesheet, then confirm the corrected timecard is resubmitted and re-review it.`;

  let task = null;
  try {
    task = await base44.entities.Task.create({
      title,
      description: note,
      acceptance_criteria: acceptance,
      assigned_to: user?.id || null,
      assigned_by: user?.id || null,
      priority: 'normal',
      source: 'timecard_reject',
      status: 'pending',
      due_date: addDaysISO(todayLA(), 1),
      facility_id: tc.facility_id || row?.facilityId || null,
      timecard_id: tc.id,
    });
  } catch (e) {
    // The timecard is already rejected (and the caregiver possibly emailed) — be
    // honest that the follow-up task did not get created rather than silently
    // swallowing it.
    console.error('[timecardReject] follow-up task create failed', e);
    throw new Error(
      `Timecard was rejected${emailed ? ' and the caregiver was emailed' : ''}, but creating the follow-up task failed: ${e?.message || e}`,
    );
  }

  return { emailed, taskId: task?.id || null };
}
