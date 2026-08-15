// ============================================================================
// Resend a caregiver's link for ONE shift that ALREADY HAS ONE.
//
// ── THE PROBLEM THIS EXISTS FOR ─────────────────────────────────────────────
// "Resend link" on /timesheets calls the targeted send, and the issuer refuses
// with `link_exists` whenever a live timesheet_link row exists for the shift.
// That refusal fires on the ONLY case the office ever presses the button for: a
// caregiver saying "I can't find the email" already HAS a link. So the button
// worked exclusively for shifts that never got one, and every real request — ~90
// during the last close, and more since, daily — went to a developer to revoke
// and reissue by SQL.
//
// Lifting the refusal is a two-step the browser can do for itself: REVOKE the
// live row, then call the SAME targeted send, which now sees no live link and
// mints one. No edge function changes, nothing to deploy. (timesheet_link has RLS
// disabled and grants UPDATE to `authenticated`, so a signed-in office user can
// revoke a row directly. That was checked before this module was written.)
//
// ── WHAT IS DELIBERATELY NOT BYPASSED ───────────────────────────────────────
// Only "a link already exists" is being lifted. Every other refusal is correct
// and stays: no_email (nothing to send to), already_submitted (a rejected
// timecard — the remedy is Reject Again on Timecard Approval), period_closed (a
// locked period must not reopen), domain_not_verified (the sender is broken).
//
// Three of those are enforced HERE, at the send call site, not only by whichever
// rows the screen chooses to draw a button on — a CANCELLED shift (PR #656), a
// shift that HAS NOT STARTED (PR #671) and a shift that already holds a timecard.
// The first two are the double-pay and dead-link paths; the third is the one the
// probe cannot see, because the issuer reports `link_exists` before it looks at
// the timecard. All three must refuse BEFORE anything is revoked.
//
// Those are enforced by the issuer, not here — but the issuer only reports them
// AFTER we would have revoked. So this runs a dry-run probe FIRST and refuses to
// revoke anything unless `link_exists` is the only thing in the way. Belt and
// braces: if the send is skipped anyway (the caregiver submitted in the seconds
// between the probe and the send, say), the revoked rows are put back exactly as
// they were. The office must never be left with a caregiver whose working link
// was destroyed for a send that then didn't happen.
//
// ── WHY THE REVOKE ALSO STAMPS valid_until ──────────────────────────────────
// The portal's fetch/submit path does NOT read status='revoked' — `linkRevoked`
// gates only the unavailability actions and the rejected-timecard reopen (see
// supabase/functions/timesheet-portal/index.ts). A revoked-but-unexpired token
// therefore still renders a live, submittable form, which would leave TWO working
// tokens for one shift; the second submission hits the timecard's
// UNIQUE (staff_id, facility_id, work_date) and comes back as a raw insert_failed.
// Stamping the old row's valid_until to now puts it in the portal's EXISTING
// `expired` state — a clean "this link has expired, ask your home for a new one"
// page with can_request_new_link — instead of an error.
//
// This is the OLD row only. The NEW link's valid_until is never set by anything
// here: enforce_timesheet_link_grace owns it and takes the LATER of shift_end+24h
// and the open period's lock_at, which is what stops a reissue for a back-dated
// shift from being born expired.
// ============================================================================

import { base44 } from '@/api/base44Client';
import { sendLinkNow, probeLinkSend } from '@/lib/timesheetLinkSend';
// The three-state due predicate the whole Timesheets screen reads (PR #671).
// Imported rather than re-derived so "has this shift happened yet?" has exactly
// one answer on this page.
import { shiftDueState, DUE_NOT_YET } from '@/lib/timesheetsData';

// The statuses the ISSUER treats as a live link — the exact set behind the
// `link_exists` refusal (isLiveLink in
// supabase/functions/_shared/timesheetLinkGuards.ts). 'expired' is in it: it WAS
// live once, and the remedy for an expired link is a deliberate re-issue. These
// are the rows that must be revoked for a resend to get through, and the only
// rows this module ever touches.
export const BLOCKING_LINK_STATUSES = new Set(['issued', 'used', 'expired']);

export function blocksReissue(link) {
  return !!link && BLOCKING_LINK_STATUSES.has(link.status);
}

// Did this link actually reach the caregiver's inbox? `sent_at` is the only proof
// — a row at 'issued' with a NULL sent_at is a link the issuer created and never
// delivered (121 such rows exist in production). It matters because it decides
// whether the confirmation must warn about an email the caregiver still has.
export function reachedCaregiver(link) {
  return !!link?.sent_at;
}

// Of the rows being replaced, the one the caregiver is holding — what "the link
// already sent" refers to. Delivered rows outrank never-sent stubs; newest wins
// within a tier. (Related to but NOT the same question as pickLink() in
// timesheetsData, which chooses the row that best REPRESENTS a shift for display
// and therefore ranks `used` above `sent`.)
function stamp(l) {
  const t = Date.parse(l?.sent_at || l?.created_at || l?.valid_from || '');
  return Number.isNaN(t) ? 0 : t;
}
export function pickReplaced(links) {
  return (links || []).reduce((best, l) => {
    if (!l) return best;
    if (!best) return l;
    const rl = reachedCaregiver(l) ? 1 : 0;
    const rb = reachedCaregiver(best) ? 1 : 0;
    if (rl !== rb) return rl > rb ? l : best;
    return stamp(l) > stamp(best) ? l : best;
  }, null);
}

const listLinks = async (assignmentId) => {
  const rows = await base44.entities.TimesheetLink.filter(
    { schedule_assignment_id: assignmentId }, '-created_date', 50,
  );
  return Array.isArray(rows) ? rows : [];
};

/**
 * Resend the link for one shift, replacing any live link it already has.
 *
 * @param row  a /timesheets row: { assignmentId, cancelled, caregiverEmail, ... }
 * @param deps test seams only — the real implementations are the defaults.
 * @returns {Promise<{sent: boolean, reason: string|null, to: string|null,
 *                    revoked: number, restored: number, replacedSent: boolean}>}
 *          `reason` is the machine-readable skip code when nothing was sent; feed
 *          it to resendSkipMessage() for words. Throws only on a transport or
 *          auth failure, or on a cancelled shift (see below).
 */
export async function resendTimesheetLink(row, deps = {}) {
  const {
    list = listLinks,
    probe = probeLinkSend,
    send = sendLinkNow,
    update = (id, patch) => base44.entities.TimesheetLink.update(id, patch),
    now = () => new Date().toISOString(),
  } = deps;

  const assignmentId = row?.assignmentId;
  if (!assignmentId) throw new Error('Missing shift id.');

  // A CANCELLED shift is never resent, and the guard lives HERE as well as on the
  // screen because the failure mode is money: these rows are closed duplicates of
  // days the caregiver was double-scheduled and has already been paid for once,
  // and a link invites a second submission for the same day. A guard at the send
  // call site cannot be reintroduced by any future change to which rows render a
  // button.
  if (row?.cancelled) {
    const e = new Error('This shift was cancelled — no link will be sent.');
    e.code = 'CANCELLED_SHIFT';
    throw e;
  }

  // A shift that HAS NOT STARTED is never hand-issued either. The scheduled run
  // mints its link ~15 hours ahead, so a manual send now does not fill a gap — it
  // revokes the token that run is about to issue (or has just issued), and the
  // caregiver clicks a dead link on the morning of her shift. Same reasoning as
  // the cancelled guard: the screen refuses it too, but the refusal that matters
  // is the one no render change can route around.
  if (shiftDueState(row) === DUE_NOT_YET) {
    const e = new Error('This shift has not started yet — its link is issued automatically.');
    e.code = 'SHIFT_NOT_DUE';
    throw e;
  }

  // A shift that already HAS a timecard cannot be sent to, at any card status —
  // the issuer skips it as `already_submitted`. Refusing here rather than after
  // the probe matters: the probe reports `link_exists` first (guard order in the
  // per-shift loop), so without this a rejected timecard's row would have its
  // link revoked on the way to a refusal. The remedy for a rejected card is Reject
  // Again on Timecard Approval, which is what resendSkipMessage says.
  if (row?.tc) {
    return { sent: false, reason: 'already_submitted', to: row?.caregiverEmail || null,
      revoked: 0, restored: 0, replacedSent: false };
  }

  const before = await list(assignmentId);
  const blocking = before.filter(blocksReissue);
  const replaced = pickReplaced(blocking);
  const priorIds = new Set(before.map((l) => l.id));

  // Nothing in the way: this is the original PR #655 path, byte for byte. No
  // probe, no revoke, one dispatcher call.
  if (!blocking.length) {
    const res = await send(assignmentId);
    return {
      sent: (res?.sent ?? 0) >= 1,
      reason: (res?.sent ?? 0) >= 1 ? null : (res?.reason ?? res?.results?.[0]?.skipped ?? 'not_sent'),
      to: res?.results?.[0]?.to || row?.caregiverEmail || null,
      revoked: 0, restored: 0, replacedSent: false,
    };
  }

  // Ask what would happen BEFORE destroying anything. Any answer other than
  // link_exists is a refusal that must stand, and the caregiver keeps their link.
  const p = await probe(assignmentId);
  if (!p.wouldSend && p.reason !== 'link_exists') {
    return { sent: false, reason: p.reason, to: row?.caregiverEmail || null,
      revoked: 0, restored: 0, replacedSent: false };
  }

  // Revoke the live rows. Their prior state is kept so an unsuccessful send can
  // be undone. A revoke that fails is not fatal on its own — the send below is
  // the real test of whether the way is clear.
  const at = now();
  const undo = [];
  for (const l of blocking) {
    try {
      await update(l.id, { status: 'revoked', valid_until: at });
      undo.push({ id: l.id, status: l.status, valid_until: l.valid_until });
    } catch (e) {
      console.warn('[resendTimesheetLink] could not revoke link', l.id, e);
    }
  }

  let res;
  try {
    res = await send(assignmentId);
  } catch (e) {
    // The send THREW: we cannot tell whether a link was minted and mailed. Putting
    // the old token back could hand the caregiver two working links, so the
    // revoke stands and the error is reported. The row stays on the list.
    e.code = e.code || 'SEND_NOW_FAILED';
    throw e;
  }

  if ((res?.sent ?? 0) >= 1) {
    await recordReissue({ assignmentId, priorIds, replacedId: replaced?.id || null, list, update });
    return {
      sent: true, reason: null,
      to: res?.results?.[0]?.to || row?.caregiverEmail || null,
      revoked: undo.length, restored: 0,
      replacedSent: reachedCaregiver(replaced),
    };
  }

  // A structured skip — the issuer decided not to send. Nothing was minted, so
  // put the caregiver's link back exactly as it was.
  let restored = 0;
  for (const u of undo) {
    try {
      await update(u.id, { status: u.status, valid_until: u.valid_until });
      restored++;
    } catch (e) {
      console.warn('[resendTimesheetLink] could not restore link', u.id, e);
    }
  }
  return {
    sent: false,
    reason: res?.reason ?? res?.results?.[0]?.skipped ?? 'not_sent',
    to: row?.caregiverEmail || null,
    revoked: undo.length, restored, replacedSent: false,
  };
}

// Point the new row at the one it replaced, using the column that already exists
// for exactly this (`timesheet_link.reissue_of`, already read by linkState() as
// `reissued`). It is what makes repeated resends to one caregiver visible without
// a SQL prompt — a chain of reissue_of on one assignment IS the count.
//
// Strictly best-effort: the link is already sent and the caregiver already has it.
// A bookkeeping write must never turn a successful send into an error on screen.
async function recordReissue({ assignmentId, priorIds, replacedId, list, update }) {
  if (!replacedId) return;
  try {
    const after = await list(assignmentId);
    const fresh = after.filter((l) => l && !priorIds.has(l.id));
    // Exactly one new row is the only case that can be attributed with certainty.
    if (fresh.length !== 1 || fresh[0].reissue_of) return;
    await update(fresh[0].id, { reissue_of: replacedId });
  } catch (e) {
    console.warn('[resendTimesheetLink] could not record reissue_of', e);
  }
}
