// ============================================================================
// unavailabilityNotify.js — telling the caregiver what happened to their notice.
//
// The /unavailability queue could already acknowledge a notice or flag a
// coverage conflict, but nothing was ever sent back. The comment in
// unavailabilityQueue.js even calls the conflict note "the only thing the
// caregiver gets back" — and no email existed. The only way a caregiver could
// learn the outcome was to reopen their link and notice the status had changed,
// which nobody does.
//
// The conflict case is the risk this module exists for: the office says "we
// can't cover that day", the caregiver never hears, assumes it's settled, and
// doesn't show up. That is an uncovered home.
//
// ── THE DECISION ALWAYS LANDS FIRST ─────────────────────────────────────────
// This module NEVER writes to time_off and never wraps the decision. The caller
// (src/pages/Unavailability.jsx) records the decision through
// acknowledgeUnavailability / flagUnavailabilityConflict — compare-and-swap
// guards and all, untouched — and only THEN calls in here. So a mail failure is
// structurally incapable of rolling back an acknowledgement or a conflict: by
// the time this function runs, the row is already decided.
//
// Nothing here throws. Every failure path returns { emailed: false, reason }.
//
// ── NO EMAIL ON FILE — NEVER SILENT ─────────────────────────────────────────
// ~34 active staff have no contact_email, and Resend marks hard-bounced
// addresses with staff.email_bounced_at. A caregiver we cannot reach must not
// be quietly dropped: the decision still stands, and we create a follow-up task
// flagged "(NO EMAIL)" for the deciding reviewer — the same flag the timecard
// reject flow uses (src/lib/timecardReject.js) — so somebody knows to pick up
// the phone. A send that FAILS is treated identically: the real-world outcome
// is the same, the caregiver was not told.
//
// ── IDENTITY ────────────────────────────────────────────────────────────────
// The from-address, display name, reply-to and brand colours are the
// caregiver's OWN LLC's, resolved through their assigned facility → llc_id →
// llc_sender, exactly as the reject email does. The twelve LLCs are presented
// to 1099 contractors as unrelated employers; the parent company must never
// appear in one of these emails.
//
// ── VOCABULARY ──────────────────────────────────────────────────────────────
// Every caregiver-visible sentence comes from COPY in the shared renderer
// (supabase/functions/_shared/unavailabilityEmails.ts). Nothing user-facing is
// written in this file — see that module for the banned-word rule.
// ============================================================================

import { base44 } from '@/api/base44Client';
import { todayLA } from '@/lib/dateLA';
import { addDaysISO } from '@/lib/timesheetsData';
import { resolveLlcSenderIdentity } from '@/lib/llcSenders';
import { firstNameOf } from '@/lib/timecardRejectReasons';
import { formatNoticeDates } from '@/lib/unavailability';
// The SAME renderer the timesheet-portal edge function uses for the on-submit
// confirmation. It is pure TypeScript with no Deno globals and no imports of
// its own, precisely so one copy of this wording serves both sides — a conflict
// email that says different things in different places is the defect that gets
// a home uncovered.
import { renderUnavailabilityEmail } from '../../supabase/functions/_shared/unavailabilityEmails.ts';

// LAST-RESORT sender, used ONLY when the caregiver's LLC cannot be resolved to
// a usable llc_sender identity (no home on the staff record, no llc_id, no
// sender row, or a placeholder "…@PENDING.com" domain seeded before the
// sending domain is verified). This parent-company identity reaching a
// contractor's inbox is a defect — it exists so a conflict still gets told
// rather than silently dropped, and every use is logged. Mirrors the constants
// in lib/timecardReject.js.
const FALLBACK_FROM_EMAIL = 'support@sacseniorcarecrm.com';
const FALLBACK_FROM_NAME = 'Sacramento Senior Care';
const FALLBACK_REPLY_TO = 'support@inbox.sacseniorcarecrm.com';

/** Why the caregiver was not told. Surfaced to the reviewer, never to them. */
export const NOT_TOLD = {
  NO_ADDRESS: 'no_email',
  BOUNCING: 'email_bouncing',
  SEND_FAILED: 'send_failed',
};

const REASON_TEXT = {
  [NOT_TOLD.NO_ADDRESS]: 'no email address on file',
  [NOT_TOLD.BOUNCING]: 'their email address is hard-bouncing (mail to it does not arrive)',
  [NOT_TOLD.SEND_FAILED]: 'the email failed to send',
};

// Resolve the caregiver's name and reachability. Prefers what the queue row
// already carries (fetchUnavailabilityQueue enriches every row with these), and
// falls back to a staff lookup only when the row didn't.
async function resolveCaregiver(row) {
  const fromRow = {
    name: row?.staffName || null,
    email: typeof row?.contactEmail === 'string' ? row.contactEmail.trim() : '',
    bouncedAt: row?.emailBouncedAt || null,
  };
  if ('contactEmail' in (row || {})) return fromRow;
  if (!row?.staff_id) return fromRow;
  try {
    const rows = await base44.entities.Staff.filter({ id: row.staff_id });
    const s = Array.isArray(rows) ? rows[0] : null;
    return {
      name: fromRow.name || `${s?.first_name || ''} ${s?.last_name || ''}`.trim() || null,
      email: (s?.contact_email || '').trim(),
      bouncedAt: s?.email_bounced_at || null,
    };
  } catch (e) {
    console.warn('[unavailabilityNotify] staff lookup failed', e);
    return fromRow;
  }
}

// Facility → llc_id → llc_sender. `row.homeId` is the caregiver's
// staff.assigned_facility_id, which is what the queue already joins on.
// Returns the sender row, or null when any hop is missing.
async function resolveLlcSender(homeId) {
  if (!homeId) return null;
  try {
    const facs = await base44.entities.Facility.filter({ id: homeId });
    const llcId = (Array.isArray(facs) ? facs[0] : null)?.llc_id;
    if (!llcId) return null;
    const senders = await base44.entities.LlcSender.filter({ llc_id: llcId });
    return (Array.isArray(senders) ? senders[0] : null) || null;
  } catch (e) {
    console.warn('[unavailabilityNotify] llc_sender lookup failed', e);
    return null;
  }
}

// The caregiver-visible sending identity. resolveLlcSenderIdentity is the shared
// gate (blank fields AND placeholder PENDING domains fail it); an inactive
// sender row is refused for the same reason send-timesheet-reminders refuses it.
function senderIdentityFor(sender, noticeId) {
  const identity = resolveLlcSenderIdentity(sender);
  if (identity.ready && sender?.is_active !== false) {
    return { fromEmail: identity.fromEmail, fromName: identity.fromName, replyTo: identity.replyTo, llcResolved: true };
  }
  console.warn(
    `[unavailabilityNotify] no usable LLC sender for notice ${noticeId || '(unknown)'} ` +
      `(${identity.reason || 'llc_sender is inactive'}); falling back to the shared ${FALLBACK_FROM_EMAIL} identity.`,
  );
  return { fromEmail: FALLBACK_FROM_EMAIL, fromName: FALLBACK_FROM_NAME, replyTo: FALLBACK_REPLY_TO, llcResolved: false };
}

// Hidden per-notice thread, idempotent on external_thread_key. Exists ONLY so
// crm-send-messages logs the send to communication_message (it only logs when a
// thread_id is supplied). inbox_type='unavailability' is a non-inbox value no
// personal/team/internal inbox query matches, so it never surfaces in the CRM
// inbox — a caregiver's unavailability must not land in a shared mailbox.
// Best-effort: a failure here just means the email sends unlogged.
async function getOrCreateNoticeThread(noticeId, subject) {
  const external_thread_key = `unavailability_${noticeId}`;
  try {
    const existing = await base44.entities.CommunicationThread.filter({ external_thread_key });
    if (Array.isArray(existing) && existing.length > 0) return existing[0];
  } catch (e) {
    console.warn('[unavailabilityNotify] thread lookup failed', e);
  }
  return base44.entities.CommunicationThread.create({
    external_thread_key,
    inbox_type: 'unavailability',
    source_channel: 'system',
    subject,
    status: 'open',
    last_message_at: new Date().toISOString(),
  });
}

// The reviewer's "you have to phone this person" task. Created ONLY when the
// caregiver was not told. A conflict is due TODAY and high priority — an
// un-delivered conflict is an uncovered home, and it stops being fixable once
// the date arrives. An un-delivered acknowledgement is a courtesy gap, so it is
// normal priority and due tomorrow, matching the reject flow.
async function flagNotTold({ row, kind, note, reason, staffName, datesLabel, user }) {
  const conflict = kind === 'conflict';
  const who = staffName || 'the caregiver';
  const title = conflict
    ? `Follow up (NO EMAIL): coverage conflict — ${who} ${datesLabel}`
    : `Follow up (NO EMAIL): unavailability acknowledged — ${who} ${datesLabel}`;
  const acceptance = [
    conflict
      ? `${who} has NOT been told there is a coverage conflict on ${datesLabel} — ${REASON_TEXT[reason] || 'they could not be emailed'}.`
      : `${who} has NOT been told their ${datesLabel} notice was acknowledged — ${REASON_TEXT[reason] || 'they could not be emailed'}.`,
    conflict
      ? `Call them. Until you speak to them they will assume ${datesLabel} is settled and may not come in.`
      : `Call or text them so they know we've noted ${datesLabel} and are staffing around it.`,
    reason === NOT_TOLD.SEND_FAILED
      ? `Then check whether their address still works — the send itself failed, the address may be fine.`
      : `Then put a working email on their staff record so the next one reaches them.`,
  ].join('\n\n');

  try {
    const task = await base44.entities.Task.create({
      title,
      description: note || null,
      acceptance_criteria: acceptance,
      assigned_to: user?.id || null,
      assigned_by: user?.id || null,
      priority: conflict ? 'high' : 'normal',
      source: 'unavailability_decision',
      status: 'pending',
      due_date: conflict ? todayLA() : addDaysISO(todayLA(), 1),
      facility_id: row?.homeId || null,
    });
    return task?.id || null;
  } catch (e) {
    // The decision already stands; be loud in the console rather than pretending
    // a reviewer was warned.
    console.error('[unavailabilityNotify] NO EMAIL follow-up task create failed', e);
    return null;
  }
}

/**
 * Tell a caregiver what the office decided about their unavailability notice.
 *
 * Call this AFTER the decision has been recorded — it neither writes nor reads
 * time_off, and it never throws.
 *
 * @param opts.row   the decided queue row (id, staff_id, starts_on, ends_on,
 *                   staffName, homeId, and — when the queue enriched it —
 *                   contactEmail / emailBouncedAt)
 * @param opts.kind  'acknowledged' | 'conflict'
 * @param opts.note  the office's note. Optional on an acknowledgement, required
 *                   on a conflict (enforced by the queue and the dialog).
 * @param opts.user  the deciding reviewer — owns the NO EMAIL follow-up task
 * @returns {Promise<{emailed: boolean, reason: string|null, taskId: string|null,
 *                    toEmail: string|null, llcResolved: boolean}>}
 */
export async function notifyUnavailabilityDecision({ row, kind, note, user }) {
  const datesLabel = formatNoticeDates(row?.starts_on, row?.ends_on);
  const caregiver = await resolveCaregiver(row);
  const staffName = caregiver.name;

  // Reachability, decided exactly as the scheduling board decides it: an
  // address on file AND not known-bouncing. A suppressed address is
  // functionally identical to no address — mail to it does not arrive.
  let reason = null;
  if (!caregiver.email) reason = NOT_TOLD.NO_ADDRESS;
  else if (caregiver.bouncedAt) reason = NOT_TOLD.BOUNCING;

  let llcResolved = false;
  if (!reason) {
    const sender = await resolveLlcSender(row?.homeId);
    const identity = senderIdentityFor(sender, row?.id);
    llcResolved = identity.llcResolved;
    try {
      const { subject, html, text } = renderUnavailabilityEmail(kind, {
        sender: sender || {},
        first: firstNameOf(staffName),
        datesLabel,
        officeNote: note || null,
        replyTo: identity.replyTo,
      });
      let threadId = null;
      try {
        const thread = await getOrCreateNoticeThread(row?.id, subject);
        threadId = thread?.id || null;
      } catch (e) {
        console.warn('[unavailabilityNotify] thread getOrCreate failed; sending unlogged', e);
      }
      await base44.functions.invoke('crmSendMessage', {
        type: 'email',
        to_email: caregiver.email,
        from_email: identity.fromEmail,
        from_display_name: identity.fromName,
        reply_to_email: identity.replyTo,
        thread_id: threadId || undefined,
        conversation_id: threadId || undefined,
        subject,
        text,
        body_html: html,
      });
    } catch (e) {
      // Best-effort by design — the decision is already recorded and must stay
      // recorded. But the caregiver was NOT told, so this falls through to the
      // same follow-up task a missing address gets.
      console.warn('[unavailabilityNotify] caregiver email failed (non-blocking)', e);
      reason = NOT_TOLD.SEND_FAILED;
    }
  }

  if (!reason) {
    return { emailed: true, reason: null, taskId: null, toEmail: caregiver.email, llcResolved };
  }

  const taskId = await flagNotTold({ row, kind, note, reason, staffName, datesLabel, user });
  return { emailed: false, reason, taskId, toEmail: null, llcResolved };
}
