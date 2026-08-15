// ============================================================================
// Targeted caregiver-link send — shared by BOTH scheduling boards.
//
// Links are staged by a scheduled run for shifts starting ~15 hours out. A
// caregiver added to the schedule AFTER that run has already passed for their
// shift is never looked at again by it: no email, no portal page, no signed
// timecard — and nothing on screen says a link was skipped. This module is the
// manual escape hatch both boards call to issue that one link immediately.
//
// It lives in its own file (rather than in schedulingData.js) purely to keep the
// import graph acyclic: schedulingData.js already imports schedulerV7Data.js, so
// the legacy board could not import back from it without creating the Vite
// "Detected cycle while resolving name 'default'" failure CLAUDE.md warns about.
// Both boards import THIS module instead, and neither imports the other.
//
// COPY RULE: caregivers are 1099 contractors, so the word "timesheet" must never
// be shown to them or to the scheduler acting on their behalf. Every noun comes
// from the LLC's own `llc_sender.doc_noun`; "Timesheet" is only ever rendered
// when that LLC's doc_noun is literally "Timesheet" (or is unset) — the same rule
// as docNounOf() in supabase/functions/_shared/caregiverEmails.ts.
// ============================================================================

import { supabase } from '@/lib/supabaseClient';
// The window the scheduled run covers, owned by the pure detection module so the
// "should we prompt?" rule and the "No link issued" flag can never drift apart.
// (The dependency only goes this way: schedulingIssues.js imports nothing, which
// keeps it pure and unit-testable without a Supabase client.)
import { LINK_WINDOW_HOURS } from '@/lib/schedulingIssues';

export { LINK_WINDOW_HOURS };

// Hours until a shift starts (negative once it has begun). A bare timestamp (no
// Z / offset) is read as UTC — the normalisation used across the scheduling code.
// Returns Infinity when unknown, so an unparseable row never prompts.
export function hoursUntilShift(shiftStart, nowMs = Date.now()) {
  if (!shiftStart) return Infinity;
  const s = String(shiftStart);
  const norm = /[Zz]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`;
  const t = new Date(norm).getTime();
  if (isNaN(t)) return Infinity;
  return (t - nowMs) / 3600000;
}

// True when a just-created assignment falls INSIDE the link window — i.e.
// now >= (shift_start - 15h) — and so will never be picked up by the scheduled
// run. `-18` is the far edge: a shift that started that long ago is past even the
// late-submission grace, so offering to send would be noise.
export function isInsideLinkWindow(shiftStart, nowMs = Date.now()) {
  const h = hoursUntilShift(shiftStart, nowMs);
  return h < LINK_WINDOW_HOURS && h >= -18;
}

// Issue the caregiver's link for ONE named shift, right now.
//
// Invokes the dispatcher DIRECTLY as the signed-in CRM user:
// supabase.functions.invoke attaches their Supabase access token as the
// Authorization bearer, and the function accepts a single, user-initiated,
// explicitly-named send via `assignment_id`. The server-only cron_token is NEVER
// sent from the browser.
//
// Idempotent — an assignment that already has a link comes back as a skip
// (link_exists), never a second send. Returns { ok, sent, skipped, reason,
// results }; `reason` is null when it sent, otherwise the machine-readable skip
// code (feed it to linkSkipMessage for words).
export async function sendLinkNow(scheduleAssignmentId) {
  if (!scheduleAssignmentId) throw new Error('Missing shift id.');
  const { data, error } = await supabase.functions.invoke('issue-timesheet-links', {
    body: { assignment_id: scheduleAssignmentId },
  });
  if (error) {
    const e = new Error(error.message || 'Could not send the link.');
    e.code = 'SEND_NOW_FAILED';
    throw e;
  }
  if (data && data.ok === false) {
    const e = new Error(data.error || 'Could not send the link.');
    e.code = 'SEND_NOW_FAILED';
    throw e;
  }
  return data || { ok: true, sent: 0, skipped: 0, reason: 'not_sent', results: [] };
}

// Ask the dispatcher what a targeted send WOULD do, without writing anything.
//
// `dry_run` walks the identical per-shift loop — pay-period gate, facility,
// llc_sender (domain_verified), staff email, bounce flag, timecard, then the link
// guards — and returns at the point of send instead of inserting a row or mailing
// anyone. That makes it the only honest way to ask "is anything OTHER than the
// existing link in the way?" before /timesheets revokes that link to replace it.
// See resendTimesheetLink in lib/timesheetLinkResend.js, which is its only caller
// and which will not revoke anything until this comes back clean.
//
// Returns { wouldSend, reason, to }. `reason` is null when it would have sent,
// otherwise the machine-readable skip code — `link_exists` being the one code the
// resend flow is allowed to act through. Throws on transport/auth failure only.
export async function probeLinkSend(scheduleAssignmentId) {
  if (!scheduleAssignmentId) throw new Error('Missing shift id.');
  const { data, error } = await supabase.functions.invoke('issue-timesheet-links', {
    body: { assignment_id: scheduleAssignmentId, dry_run: true },
  });
  if (error) {
    const e = new Error(error.message || 'Could not check this shift.');
    e.code = 'SEND_PROBE_FAILED';
    throw e;
  }
  if (data && data.ok === false) {
    const e = new Error(data.error || 'Could not check this shift.');
    e.code = 'SEND_PROBE_FAILED';
    throw e;
  }
  const wouldSend = (data?.sent ?? 0) >= 1;
  return {
    wouldSend,
    reason: wouldSend ? null : (data?.reason ?? data?.results?.[0]?.skipped ?? 'not_sent'),
    to: data?.results?.[0]?.would_send_to || null,
  };
}

// Issue a REPLACEMENT link for one shift whose timecard was just rejected, and
// return the new token so the caller can put it in the rejection email.
//
// Distinct from sendLinkNow above, and deliberately NOT folded into it: that one
// sends the caregiver a "your <doc> is ready" email for a shift with no timecard
// yet, and stops on the link_exists / already_submitted guards. This one is for a
// shift that HAS a timecard — a rejected one — so both of those guards are true
// by definition and would skip it; `reissue_rejected` relaxes exactly those two.
// The dispatcher independently re-checks that the timecard really is
// status='rejected' before issuing, so a browser cannot use this to mint a link
// for any other shift, and it sends NO email: the rejection email is the delivery
// vehicle, and a second "your <doc> is ready" note would contradict it.
//
// Both go through the SAME dispatcher, so token generation and the valid_until
// grace stay in one place (issue-timesheet-links + the
// enforce_timesheet_link_grace trigger); nothing is duplicated here.
//
// Returns { token, url, valid_until } or null. Never throws — a rejection must
// not fail because a link could not be minted.
export async function issueCorrectionLink(scheduleAssignmentId) {
  if (!scheduleAssignmentId) return null;
  try {
    const { data, error } = await supabase.functions.invoke('issue-timesheet-links', {
      body: { only_shift_ids: [scheduleAssignmentId], reissue_rejected: true },
    });
    if (error || !data?.ok) {
      console.warn('[issueCorrectionLink] dispatcher call failed', error || data?.error);
      return null;
    }
    const r = (data.results || []).find((x) => x && x.token);
    if (!r) {
      console.warn('[issueCorrectionLink] no link issued', (data.results || [])[0]?.skipped || 'unknown');
      return null;
    }
    return { token: r.token, url: r.url || null, valid_until: r.valid_until || null };
  } catch (e) {
    console.warn('[issueCorrectionLink] threw', e);
    return null;
  }
}

// Human-readable reason a targeted send was skipped, so the prompt can explain
// why nothing went out instead of just "not sent". `docNoun` is the LLC's own
// name for the document.
export function linkSkipMessage(reason, docNoun = 'Timesheet') {
  const noun = (typeof docNoun === 'string' && docNoun.trim()) || 'Timesheet';
  const lower = noun.toLowerCase();
  switch (reason) {
    case 'link_exists': return `A ${lower} link was already issued for this shift.`;
    case 'already_submitted': return `A ${lower} has already been submitted for this shift.`;
    case 'no_email': return 'No email on file for this caregiver — nothing could be sent.';
    // The address is on file but suppressed: staff.email_bounced_at was set by a
    // hard bounce or spam complaint, and the issuer refuses to burn a send on it.
    // Editing contact_email clears the flag (DB trigger), so say what to fix.
    case 'email_bouncing': return 'This caregiver’s email address is bouncing — correct it on their staff record, then try again.';
    // The issuer caps how many links one signed-in user can mint in a burst.
    case 'link_ceiling_reached': return 'Too many links have been issued for this shift already. Wait a moment, then try again.';
    case 'no_caregiver_linked': return 'This shift has no caregiver linked, so there is nobody to send to.';
    case 'assignment_not_found': return 'That shift could not be found. Refresh the board and try again.';
    case 'period_closed': return 'That pay period is locked, so no new link can be issued for it.';
    case 'domain_not_verified': return 'This home’s sending domain isn’t verified yet — nothing could be sent.';
    case 'no_portal_url': return 'No portal URL is configured for this home’s LLC.';
    case 'no_sender': return 'No active sender is configured for this home’s LLC.';
    case 'not_a_care_home': return 'This shift isn’t at an active care home.';
    case 'no_resend_key': return 'Email sending isn’t configured — nothing could be sent.';
    case 'send_failed': return 'The email provider rejected the send. Try again shortly.';
    default: return reason ? `The ${lower} link was not sent (${reason}).` : `The ${lower} link was not sent.`;
  }
}

// Office-facing variant of the same vocabulary, for the "Resend link" action on
// /timesheets. Same reason codes, same dispatcher — but a different reader with
// a different next step in front of her.
//
// linkSkipMessage above answers a scheduler mid-flow, who has just placed a
// shift and only needs to know the link did not go. This answers the office
// working the Not-submitted list at close, whose entire job is to clear the row,
// so two codes have to name the screen that CAN clear it:
//
//   no_email          — the send can never succeed until the directory record is
//                       fixed. The other way out is entering the hours for her,
//                       which is a control on this very row.
//   already_submitted — the trap that cost hours during the Jul 25–Aug 7 close.
//                       The issuer skips a shift whose timecard exists at ANY
//                       status, INCLUDING 'rejected', so this button can never
//                       help a rejected caregiver no matter how often it is
//                       pressed. Only Reject Again on /timecard-approval issues
//                       a correction link (it goes through the same dispatcher
//                       with reissue_rejected, which relaxes exactly this
//                       guard). Saying so is the difference between a dead
//                       button and a signpost.
//
// Everything else defers to linkSkipMessage — one vocabulary, not two.
export function resendSkipMessage(reason, docNoun = 'Timesheet') {
  const noun = (typeof docNoun === 'string' && docNoun.trim()) || 'Timesheet';
  switch (reason) {
    case 'no_email':
      return `No email address on file. Add one on their staff record, or enter the ${noun.toLowerCase()} for them.`;
    case 'already_submitted':
      return 'This shift has a rejected timecard. Use Reject Again on Timecard Approval to send a correction link.';
    default:
      return linkSkipMessage(reason, noun);
  }
}
