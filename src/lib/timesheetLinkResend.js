// ============================================================================
// "Resend link" on /timesheets — RE-SEND the link she already has, whenever
// that link still works.
//
// ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
// The button had exactly one behaviour: call issue-timesheet-links, which
// always MINTS a new token before it emails. There is no code path in that
// function — cron, targeted or only_shift_ids — that emails a token which
// already exists. So for the one case the button is pressed for ("I can't find
// my email"), where the link is alive and simply lost in an inbox, the issuer's
// own idempotency guard (decideIssue → link_exists) refused and NOTHING went
// out. The office pressed a button that could not help, and the caregiver was
// told to wait.
//
// ── WHY REUSE IS NOW THE RIGHT ANSWER ───────────────────────────────────────
// It was not always. public.enforce_timesheet_link_grace() (BEFORE INSERT on
// timesheet_link) used to set valid_until = shift_end + 24 h unconditionally,
// so a link for a past shift was already dead and minting was the only option.
// Since 2026-08-13 that trigger stores the LATER of shift_end + 24 h and the
// OPEN pay period's lock_at — a link stays usable until the period locks. A
// token that is issued, unused and inside valid_until therefore still opens the
// portal, and mailing it again is strictly better than replacing it: her older
// email keeps working, so there is no live-vs-dead pair to tell apart.
//
// ── HOW THE RE-SEND STAYS IDENTICAL ─────────────────────────────────────────
// A caregiver who gets a differently-worded email treats it as a DIFFERENT
// document. So the re-send does not compose anything of its own: it calls
// renderLinkEmail() from supabase/functions/_shared/caregiverEmails.ts — the
// very function issue-timesheet-links calls — with the same facts, and sends
// from the same llc_sender identity. That module is pure TypeScript with no
// imports and no Deno globals, precisely so both sides can share it;
// src/lib/unavailabilityNotify.js already imports its sibling
// (_shared/unavailabilityEmails.ts) into the browser bundle the same way, and
// scripts/render-caregiver-email-previews.ts imports this one outside Deno.
// Subject, layout variant, doc_noun, brand colours and copy are therefore
// byte-identical to the email she was originally sent.
//
// ── NO EDGE FUNCTION IS TOUCHED ─────────────────────────────────────────────
// Nothing here changes issue-timesheet-links, token generation, valid_until,
// the grace trigger or the reminder cron, and no migration is added. The MINT
// path still delegates to the untouched dispatcher (sendLinkNow); only the
// REUSE path sends from here, through the shared crm-send-messages sender every
// other caregiver email in the browser bundle already uses (so the server-side
// TEST_MODE sandbox applies for free).
//
// COPY RULE: caregivers are 1099 contractors. The word "timesheet" is never
// shown to them; every noun comes from the LLC's own llc_sender.doc_noun.
// ============================================================================

import { base44 } from '@/api/base44Client';
import { sendLinkNow, resendSkipMessage } from '@/lib/timesheetLinkSend';
import { resolveLlcSenderIdentity } from '@/lib/llcSenders';
import { isCancelledShift, shiftDueState, DUE_NOT_YET, fmtDayTime } from '@/lib/timesheetsData';
// The SAME renderer issue-timesheet-links uses for the "your <doc> is ready"
// email. Imported, never reimplemented — see the header.
import { renderLinkEmail } from '../../supabase/functions/_shared/caregiverEmails.ts';

// The two labels the issuer builds for the email body, reproduced exactly (see
// laDate / laTime in supabase/functions/issue-timesheet-links/index.ts). Pacific
// Time, because that is the only calendar the homes run on.
const laDate = (iso) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric',
  }).format(new Date(iso));
const laTime = (iso) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(iso));

const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');

// ── WHICH LINK, IF ANY, CAN BE RE-SENT ──────────────────────────────────────
//
// Pure so vitest can exercise every branch without a Supabase client. Returns
// the link to re-send, or the REASON there is none — the caller needs that
// reason because "sent again" and "new link sent" mean opposite things to the
// person on the phone.
//
// Reusable = status 'issued' AND valid_until still in the future. That is the
// exact shape the portal opens:
//   • 'used'    — she already submitted through it (timesheet-portal stamps
//                 used_at + status='used' on submit), so a timecard exists and
//                 the already_submitted guard owns this row, not us.
//   • 'expired' — dead at the portal door.
//   • 'revoked' — dead at the portal door. Two kinds exist and both are dead:
//                 a failed send (sent_at NULL, 122 such rows) and a deliberate
//                 revoke by the reject flow (sent_at set).
//
// A token belongs to ONE caregiver; a row whose staff_id is someone else's is
// never a candidate, mirroring resolveCorrectionLink() in lib/timecardReject.js.
export function chooseResendLink(links, { staffId = null, nowMs = Date.now() } = {}) {
  const mine = (links || []).filter(
    (l) => l && l.token && (!staffId || !l.staff_id || l.staff_id === staffId),
  );
  const until = (l) => {
    const t = l?.valid_until ? new Date(l.valid_until).getTime() : NaN;
    return Number.isNaN(t) ? 0 : t;
  };
  const newestFirst = [...mine].sort((a, b) => until(b) - until(a));

  const live = newestFirst.filter((l) => l.status === 'issued' && until(l) > nowMs);
  if (live.length) return { link: live[0], why: 'reusable' };

  if (!mine.length) return { link: null, why: 'none' };
  const newest = newestFirst[0];
  if (newest.status === 'used') return { link: null, why: 'submitted' };
  if (newest.status === 'revoked') return { link: null, why: 'revoked' };
  return { link: null, why: 'expired' };
}

// ── WHAT THE OFFICE IS TOLD ─────────────────────────────────────────────────
//
// The whole point of the change: these two outcomes are not interchangeable.
// Whoever is on the phone has to know whether to say "check again, the one you
// have still works" or "delete the old one, it's dead now".
//
// The third line exists because the honest answer is sometimes neither. A row
// can sit at status 'issued' with sent_at NULL — the send failed and the revoke
// that should have followed it also failed (issue-timesheet-links reports that
// as mark_failed_error). The token IS live and re-sending it is right, but
// telling her "the earlier email still works too" would be a lie: there was no
// earlier email.
export function resendOutcomeMessage({ mode, why, hadPriorSend = true } = {}) {
  if (mode === 'reused') {
    return hadPriorSend
      ? 'Sent again — the earlier email still works too.'
      : 'Sent — no earlier email for this shift ever left, so this is the first one to reach her.';
  }
  const because = {
    none: ' There was no link for this shift before now.',
    expired: ' The earlier link had expired.',
    revoked: ' The earlier link had been revoked.',
  }[why] || '';
  return `New link sent — the earlier email no longer works.${because}`;
}

// Title for the toast, in the LLC's own vocabulary.
export function resendOutcomeTitle({ mode, docNoun = 'Timesheet' } = {}) {
  const noun = trimmed(docNoun) || 'Timesheet';
  return mode === 'reused' ? `${noun} link sent again` : `New ${noun} link sent`;
}

// ── DID THE EMAIL ACTUALLY LEAVE? ───────────────────────────────────────────
//
// crm-send-messages answers HTTP 200 with `{ error }` on a Resend failure
// rather than throwing, so awaiting the invoke is NOT proof of delivery — the
// same trap lib/attendanceAlertEmails.js documents. A provider message id is
// the only positive evidence, and it is the id a later bounce event joins on.
//
// Four rows in the last week carry sent_at with resend_email_id NULL: the row
// says "sent" and nothing ever reached her. Those must read as FAILURES here,
// so the row stays resendable instead of latching to "Link sent".
export function providerMessageId(payload) {
  const p = payload && typeof payload === 'object' ? (payload.data ?? payload) : null;
  if (!p || typeof p !== 'object') return null;
  for (const key of ['id', 'message_id', 'resend_email_id', 'resend_id', 'email_id']) {
    const v = p[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

// A first-name greeting, matching firstNameOf in lib/timecardRejectReasons.js
// and what issue-timesheet-links passes (staff.first_name).
const firstOf = (staff, fallbackName) =>
  trimmed(staff?.first_name) || trimmed(String(fallbackName || '').split(/\s+/)[0]) || 'there';

const one = async (entity, query) => {
  const rows = await base44.entities[entity].filter(query);
  return (Array.isArray(rows) ? rows[0] : null) || null;
};

// Everything the shared renderer and the guards need, read fresh. The screen row
// is a cached snapshot; a shift cancelled ten minutes ago still renders a button.
async function loadContext(assignmentId) {
  const shift = await one('ScheduleAssignment', { id: assignmentId });
  if (!shift) return { fail: 'assignment_not_found' };
  if (!shift.staff_id) return { fail: 'no_caregiver_linked' };

  const facility = shift.facility_id ? await one('Facility', { id: shift.facility_id }) : null;
  if (!facility || facility.status !== 'active' || facility.facility_type !== 'main') {
    return { fail: 'not_a_care_home' };
  }

  const sender = facility.llc_id ? await one('LlcSender', { llc_id: facility.llc_id }) : null;
  if (!sender || sender.is_active === false) return { fail: 'no_sender' };
  if (!sender.domain_verified) return { fail: 'domain_not_verified' };

  const staff = await one('Staff', { id: shift.staff_id });
  if (!staff || !trimmed(staff.contact_email)) return { fail: 'no_email' };
  // staff.email_bounced_at is stamped by a hard bounce or spam complaint.
  // Re-sending to it burns a send and proves nothing; editing contact_email
  // clears the flag (DB trigger). Same refusal the issuer makes, same reason code.
  if (staff.email_bounced_at) return { fail: 'email_bouncing' };

  return { shift, facility, sender, staff };
}

// The LLC's workforce thread for this caregiver's pay period — the SAME thread
// issue-timesheet-links logs the original send into (department_key
// 'workforce', department_inbox_id = llc_id, normalized_subject
// `timesheets:{staff_id}:{period_start}`). Passing its id is what makes
// crm-send-messages write a communication_message row, so a re-send is visible
// where the original is instead of vanishing.
//
// Lookup only, never create: the issuer owns that thread's shape, and a reuse
// means a send already happened, so the thread is already there. Best-effort —
// an unlogged email still beats no email.
async function findWorkforceThreadId(staffId, llcId, periodStart) {
  if (!staffId || !llcId || !periodStart) return null;
  try {
    const t = await one('CommunicationThread', {
      department_key: 'workforce',
      department_inbox_id: llcId,
      normalized_subject: `timesheets:${staffId}:${periodStart}`,
    });
    return t?.id || null;
  } catch (e) {
    console.warn('[timesheetLinkResend] workforce thread lookup failed', e);
    return null;
  }
}

// The re-send itself: render the ORIGINAL email around the ORIGINAL token and
// hand it to the one outbound sender. Nothing on timesheet_link is written —
// the link is unchanged, and overwriting its sent_at would destroy the record of
// when the caregiver first received it (the fact /timesheets' Link column and
// every reminder decision read).
async function mailExistingToken({ link, shift, facility, sender, staff, row, periodStart }) {
  const base = trimmed(sender.portal_base_url).replace(/\/+$/, '');
  if (!base) return { ok: false, reason: 'no_portal_url' };

  const identity = resolveLlcSenderIdentity(sender);
  // A blank or "…@PENDING.com" from-address is not deliverable, and the parent
  // company must never appear in a contractor's inbox — the twelve LLCs are
  // presented to them as unrelated employers. Refuse rather than fall back.
  if (!identity.ready) return { ok: false, reason: 'no_sender' };

  const { subject, html } = renderLinkEmail({
    sender,
    first: firstOf(staff, row?.caregiverName),
    facility: facility.display_name,
    address: facility.address ?? '',
    dateLabel: laDate(shift.shift_start),
    shiftLabel: `${laTime(shift.shift_start)} – ${laTime(shift.shift_end)}`,
    url: `${base}/t/${link.token}`,
    replyTo: identity.replyTo || identity.fromEmail,
  });

  const threadId = await findWorkforceThreadId(staff.id, facility.llc_id, periodStart);

  let payload;
  try {
    const res = await base44.functions.invoke('crmSendMessage', {
      type: 'email',
      to_email: trimmed(staff.contact_email),
      thread_id: threadId || undefined,
      conversation_id: threadId || undefined,
      from_email: identity.fromEmail,
      from_display_name: identity.fromName,
      reply_to_email: identity.replyTo || identity.fromEmail,
      subject,
      // The plain-text part is deliberately a pointer, not a second copy of the
      // wording: the HTML above is the document, and a divergent text/plain
      // alternative is one more way for two emails to look like two documents.
      text: `${subject}\n\n${base}/t/${link.token}`,
      body_html: html,
    });
    payload = res?.data ?? res;
  } catch (e) {
    console.warn('[timesheetLinkResend] crmSendMessage threw', e);
    return { ok: false, reason: 'send_failed', detail: String(e?.message || e) };
  }

  if (payload?.error) return { ok: false, reason: 'send_failed', detail: String(payload.error) };
  // No provider id = no evidence anything left. See providerMessageId.
  const messageId = providerMessageId(payload);
  if (!messageId) return { ok: false, reason: 'send_unconfirmed' };

  return { ok: true, messageId, to: trimmed(staff.contact_email) };
}

/**
 * Re-send one caregiver's link for one shift.
 *
 * Reuses the token when the shift still holds a live one; mints a fresh one
 * (through the untouched issue-timesheet-links dispatcher) only when there is
 * nothing usable. Never revokes anything.
 *
 * @param row a /timesheets screen row (assignmentId, staffId, caregiverName,
 *            caregiverEmail, docNoun, scheduledStart/End, workDate, cancelled)
 * @returns {Promise<{ok: boolean, mode: 'reused'|'minted'|null, why: string|null,
 *                     reason: string|null, to: string|null, title: string,
 *                     message: string}>}
 *          `ok:false` always leaves the row resendable — nothing is latched.
 */
export async function resendTimesheetLink(row) {
  const assignmentId = row?.assignmentId;
  const docNoun = trimmed(row?.docNoun) || 'Timesheet';
  // Every refusal keeps its own words. `message: null` defers to
  // resendSkipMessage — the office-facing vocabulary that already covers every
  // reason code the issuer can return, so there is one wording, not two.
  const refuse = (reason, message) => ({
    ok: false, mode: null, why: null, reason, to: null,
    title: `${docNoun} link not sent`,
    message: message || resendSkipMessage(reason, docNoun),
  });
  if (!assignmentId) throw new Error('Missing shift id.');

  const ctx = await loadContext(assignmentId);
  if (ctx.fail) return refuse(ctx.fail, null);
  const { shift, facility, sender, staff } = ctx;

  // ── THE REFUSALS, RE-CHECKED AGAINST THE DATABASE ─────────────────────────
  // /timesheets guards cancelled and not-yet-started at the button too, and
  // deliberately so. These are the same two rules read off the CURRENT
  // schedule_assignment rather than a cached screen row, so a shift cancelled
  // since the page loaded cannot be mailed a link.
  if (isCancelledShift(shift)) {
    return refuse('shift_cancelled',
      `That shift was cancelled, so no ${docNoun.toLowerCase()} is owed for it and no link was sent.`);
  }
  const dueRow = { scheduledStart: shift.shift_start, scheduledEnd: shift.shift_end, workDate: shift.service_date };
  if (shiftDueState(dueRow) === DUE_NOT_YET) {
    return refuse('not_due_yet',
      `That shift hasn't started yet. Her link goes out automatically about 15 hours before it begins${
        shift.shift_start ? ` (starts ${fmtDayTime(shift.shift_start)})` : ''}.`);
  }

  // A locked or finalized period must never be re-opened by a link — the same
  // gate the issuer applies to every targeted send.
  const period = await one('PayPeriod', {
    period_start: { $lte: shift.service_date }, period_end: { $gte: shift.service_date },
  });
  if (period && (period.status || 'open') !== 'open') return refuse('period_closed', null);

  // A timecard at ANY status means this shift is not awaiting a first
  // submission. 'rejected' is the one the office trips over: only Reject Again
  // on /timecard-approval issues a correction link, and resendSkipMessage says
  // so. Same guard, same reason code as the issuer's already_submitted.
  const card = await one('Timecard', {
    staff_id: shift.staff_id, facility_id: shift.facility_id, work_date: shift.service_date,
  });
  if (card) return refuse('already_submitted', null);

  const links = await base44.entities.TimesheetLink.filter(
    { schedule_assignment_id: assignmentId }, '-valid_until', 50,
  );
  const choice = chooseResendLink(links, { staffId: shift.staff_id });

  // ── REUSE ─────────────────────────────────────────────────────────────────
  if (choice.link) {
    const sendResult = await mailExistingToken({
      link: choice.link, shift, facility, sender, staff, row,
      periodStart: period?.period_start || shift.service_date,
    });
    if (!sendResult.ok) {
      return refuse(sendResult.reason,
        sendResult.reason === 'send_unconfirmed'
          ? 'The mail service did not confirm the send, so treat it as NOT delivered. Nothing was revoked — her existing link still works, and you can try again.'
          : null);
    }
    const hadPriorSend = !!choice.link.sent_at;
    return {
      ok: true, mode: 'reused', why: 'reusable', reason: null, to: sendResult.to,
      title: resendOutcomeTitle({ mode: 'reused', docNoun }),
      message: resendOutcomeMessage({ mode: 'reused', hadPriorSend }),
    };
  }

  // ── MINT ──────────────────────────────────────────────────────────────────
  // Nothing usable exists, so a new token is the only option. This goes through
  // the UNCHANGED dispatcher, which owns token generation, the valid_until the
  // grace trigger stamps, the ceiling and the send-failure alert.
  const res = await sendLinkNow(assignmentId);
  const result = res?.results?.[0] || null;
  if ((res?.sent ?? 0) < 1) {
    return refuse(res?.reason ?? result?.skipped ?? 'not_sent', null);
  }
  // The dispatcher writes sent_at and resend_email_id together; a null id means
  // Resend answered without one and nothing is known to have arrived. It is
  // reported as a failure so the row stays resendable — the link row itself is
  // real, so the next press RE-SENDS that token rather than minting again.
  if (!trimmed(result?.resend_id)) {
    return refuse('send_unconfirmed',
      'A new link was created but the mail service did not confirm the send, so treat it as NOT delivered. Press Resend link again to re-send that same link.');
  }
  return {
    ok: true, mode: 'minted', why: choice.why, reason: null,
    to: result?.to || trimmed(staff.contact_email) || null,
    title: resendOutcomeTitle({ mode: 'minted', docNoun }),
    message: resendOutcomeMessage({ mode: 'minted', why: choice.why }),
  };
}
