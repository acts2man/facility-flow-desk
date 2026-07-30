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
