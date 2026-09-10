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
// ── AND WHEN SHE HAS NO LINK AT ALL ─────────────────────────────────────────
// Reuse answers half the button. The other half is the mint, and the mint was
// still being refused — by the dispatcher's own link_exists guard, on rows that
// are nothing to do with the caregiver in front of the office:
//
//   • the shift was REASSIGNED after its link was minted, so the row on it
//     carries the previous holder's staff_id (13 shifts sit like this today);
//   • her own row LAPSED — nothing flips a link's status when valid_until
//     passes, so a dead row stays 'issued' and keeps blocking its replacement.
//
// In both, Resend answered "A time log link was already issued for this shift"
// about a link she does not have, and the only way out was a developer running
// SQL — which is what has been revoking working links. The mint path now retires
// exactly those rows first (status → 'revoked', nothing else) and says which
// case it was. It never touches a live row belonging to the caregiver being sent
// to: that is a reuse, and reuse writes nothing. See classifyMintBlockers.
//
// ── AND WHY A SHIFT THAT HAS NOT ENDED CAN BE RE-SENT ───────────────────────
// The refusal on a not-yet-started shift used to sit ABOVE the link lookup, so
// it answered before anyone asked whether a token existed. That is the right
// answer for a MINT and the wrong one for a RE-SEND, and the two were being
// decided together.
//
// The mint reasoning still holds exactly as it did: a shift whose link has not
// been minted yet must not be sent early, because the token this module would
// create is the one the scheduled issuer is about to create for itself
// (LEAD_HOURS = 15 in issue-timesheet-links), and the caregiver would end up
// holding the dead half of a pair. So no link + not due = still refused, and the
// refusal now says WHEN the automatic send happens rather than only that it will.
//
// The re-send has none of that exposure. It writes nothing, mints nothing and
// revokes nothing — it puts the token she was already issued back in her inbox —
// so it cannot collide with the cron whatever the clock says. A caregiver whose
// shift is TODAY, whose 4 PM email yesterday never arrived, is the case the
// button exists for; refusing her because the shift has not ended yet sent the
// office to SQL, and SQL is what revokes working links.
//
// The gate is therefore on WHETHER A REUSABLE LINK EXISTS, not on how far off
// the shift is. Cancelled, orphan, closed-period and already-submitted are
// unchanged and still answer first.
//
// ── NO EDGE FUNCTION IS TOUCHED ─────────────────────────────────────────────
// Nothing here changes issue-timesheet-links, token generation, valid_until,
// the grace trigger or the reminder cron, and no migration is added. The MINT
// path still delegates to the untouched dispatcher (sendLinkNow); only the
// REUSE path sends from here, through the shared crm-send-messages sender every
// other caregiver email in the browser bundle already uses (so the server-side
// TEST_MODE sandbox applies for free).
//
// ── AND WHEN THE PAY PERIOD ITSELF HAS CLOSED ───────────────────────────────
// The portal gates a submission on TWO clocks, not one:
//     timesheet_link.valid_until   — the link
//     pay_period.lock_at           — the period
// (timesheet-portal/index.ts: `periodLocked` is checked BEFORE `expired`, so a
// lapsed period answers "period closed" whatever the link says.) Renewing the
// link alone therefore produces a link that opens and still refuses — which is
// exactly what a caregiver saw in the office on 2026-09-09: four past-due days,
// links extended by hand, every one reading "period closed — contact the office".
//
// The link cannot be renewed around the period either. enforce_timesheet_link_grace
// (BEFORE INSERT on timesheet_link) owns valid_until and stores the LATER of
// shift_end + 24 h and the OPEN period's lock_at; nothing this module writes to
// that column survives. So a link minted into a period whose lock_at has passed
// is born dead, and the only lever is the period's lock_at itself.
//
// Moving lock_at is a payroll act, not a convenience: it reopens the period for
// EVERY caregiver in it and can turn a closed payroll into a correction payment.
// So it is never a side effect. When the lock has lapsed the send stops and asks
// (needsReopen); only an explicit confirmation — with who and why — moves
// lock_at, by REOPEN_HOURS from now, and the link is then minted (or re-sent)
// inside the window the trigger reads. The reopen is recorded on activity_log:
// pay_period has no audit trigger and audit_log is read-only from the browser.
// A period whose status is not 'open' is still refused outright (period_closed):
// the trigger ignores non-open periods, so extending one would achieve nothing.
//
// COPY RULE: caregivers are 1099 contractors. The word "timesheet" is never
// shown to them; every noun comes from the LLC's own llc_sender.doc_noun.
// ============================================================================

import { base44 } from '@/api/base44Client';
// The raw client, for the ONE write this module makes: a status-guarded retire
// of a link row that is already dead (see retireBlockingLinks). The entity
// wrapper updates by id alone, and this update must not win a race it did not
// see — `.eq('status', ...)` is the whole point of it.
import { supabase } from '@/lib/supabaseClient';
import { sendLinkNow, resendSkipMessage } from '@/lib/timesheetLinkSend';
import { resolveLlcSenderIdentity } from '@/lib/llcSenders';
import { logActivity } from '@/lib/activityLog';
import { isCancelledShift, shiftDueState, DUE_NOT_YET, fmtDayTime, fmtLockAt } from '@/lib/timesheetsData';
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

// The screen's copy of the same question, so /timesheets can shape the button
// before anything is sent: does this row hold a token that could simply be
// mailed again? Deliberately the SAME decision — one function, so a row that
// offers "Resend link" and the send that follows it can never disagree.
//
// The screen holds ONE link per row (pickLink in lib/timesheetsData.js), so this
// is answered off a single row; resendTimesheetLink re-asks it against every
// link on the shift, read fresh. When the two differ the send wins — a stale
// screen may under-offer, and under-offering costs a refusal message rather than
// a wrong send.
export function hasReusableLink(links, opts = {}) {
  return !!chooseResendLink(links, opts).link;
}

// Row-shaped convenience for the screen: the /timesheets row carries `link`
// (already scoped to this row's caregiver) and `staffId`.
export function rowHasReusableLink(row, nowMs = Date.now()) {
  return hasReusableLink(row?.link ? [row.link] : [], { staffId: row?.staffId || null, nowMs });
}

// ── WHAT THE DISPATCHER WILL REFUSE TO MINT AROUND ───────────────────
//
// chooseResendLink above answers "can THIS caregiver re-use a token?" and is
// therefore scoped to her staff_id and to valid_until. decideIssue() inside
// issue-timesheet-links answers a different question with a different scope: it
// reads EVERY row on the shift, ignores staff_id and ignores valid_until, and
// counts status issued / used / expired as "this shift already has a link"
// (isLiveLink in supabase/functions/_shared/timesheetLinkGuards.ts).
//
// Those two scopes disagree in exactly two shapes, and in both of them the
// office pressed Resend, nothing was sent, and the toast read "A time log link
// was already issued for this shift" — about a link the caregiver does not have:
//
//   • REASSIGNED SHIFT. The shift was staffed by someone else when the link was
//     minted and has since been handed to this caregiver, so the row on it
//     carries the PREVIOUS holder's staff_id. She has no link at all, and the
//     mint that would give her one is refused because of the other caregiver's.
//     (Walesi Vakararawa, 08/18 at #25 Sacramento Senior Living: the row on that
//     shift had gone to Winna Toka on 08/17. 13 shifts sit in this state.)
//   • DEAD OWN LINK. Her own row is still status 'issued' but valid_until has
//     passed — nothing flips the status when a link lapses, so it stays 'issued'
//     forever and keeps blocking the replacement it should be prompting.
//
// Both were being cleared by hand, with SQL, which is what revokes a working
// link: run against the wrong row it takes away the token the caregiver is
// actually holding. Retiring these rows in code is the same operation aimed
// precisely — and it is the ONLY lever available, because unblocking the
// dispatcher without touching the dispatcher means changing what it reads.
//
// A 'used' row is never retired. It is a submission that happened, and a shift
// with one does not need a new link; it needs a person to look at it.
export const DISPATCHER_TREATS_AS_LIVE = ['issued', 'used', 'expired'];

export function classifyMintBlockers(links, { staffId = null, nowMs = Date.now() } = {}) {
  const rows = (links || []).filter(
    (l) => l && l.id && DISPATCHER_TREATS_AS_LIVE.includes(l.status),
  );
  const isForeign = (l) => !!(staffId && l.staff_id && l.staff_id !== staffId);
  const stillValid = (l) => {
    const t = l?.valid_until ? new Date(l.valid_until).getTime() : NaN;
    return !Number.isNaN(t) && t > nowMs;
  };

  // A submission through this shift's link outranks everything else here.
  const used = rows.find((l) => l.status === 'used');
  if (used) {
    return { retire: [], blockedBy: 'used', blocker: used, reassignedFrom: isForeign(used) ? used.staff_id : null };
  }
  // Belt and braces: a live row belonging to THIS caregiver can only be here if
  // chooseResendLink somehow passed it over, and re-sending it is always better
  // than replacing it. Refuse loudly rather than quietly revoke a working link —
  // that is the one outcome this whole module exists to prevent.
  const ownLive = rows.find((l) => !isForeign(l) && l.status === 'issued' && stillValid(l));
  if (ownLive) return { retire: [], blockedBy: 'own_live', blocker: ownLive, reassignedFrom: null };

  const retire = rows.map((l) => ({
    id: l.id,
    status: l.status,
    staff_id: l.staff_id || null,
    kind: isForeign(l) ? 'reassigned' : 'expired',
  }));
  const foreign = retire.find((r) => r.kind === 'reassigned');
  return { retire, blockedBy: null, blocker: null, reassignedFrom: foreign ? foreign.staff_id : null };
}

// Retire the rows above so the untouched dispatcher can mint.
//
// status → 'revoked', and NOTHING else. sent_at is deliberately left alone: a
// revoked row that never sent is the signature of a FAILED send (isFailedSend),
// which blocks the hourly sweep, and these rows are not that. valid_until is
// left alone too — enforce_timesheet_link_grace owns that column.
//
// The update is guarded on the status it was read at, so of two people pressing
// Resend at the same moment only one retires the row; the loser is told to try
// again rather than both minting. `select('id')` is what makes a lost guard
// visible: PostgREST reports zero rows rather than an error.
async function retireBlockingLinks(rows) {
  for (const r of rows) {
    const { data, error } = await supabase
      .from('timesheet_link')
      .update({ status: 'revoked' })
      .eq('id', r.id)
      .eq('status', r.status)
      .select('id');
    if (error) return { ok: false, reason: 'retire_failed', detail: error.message };
    if (!Array.isArray(data) || data.length === 0) return { ok: false, reason: 'retire_raced' };
  }
  return { ok: true };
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
//
// `validUntil` is the expiry READ BACK off the link row after the send — what
// the grace trigger actually stored, never what was asked for — so the office
// can tell the caregiver how long she has. `reopenedUntil` is set only when this
// send moved the pay period's lock, and says so: the person who confirmed the
// reopen needs to see in the confirmation that it happened.
export function resendOutcomeMessage({
  mode, why, hadPriorSend = true, priorHolder = null, validUntil = null, reopenedUntil = null,
} = {}) {
  const tail = [validUntilSentence(validUntil), reopenedSentence(reopenedUntil)]
    .filter(Boolean).map((t) => ` ${t}`).join('');
  if (mode === 'reused') {
    return (hadPriorSend
      ? 'Sent again — the earlier email still works too.'
      : 'Sent — no earlier email for this shift ever left, so this is the first one to reach her.') + tail;
  }
  // 'reassigned' is not "her earlier link died" at all — she never had one. The
  // sentence has to say whose link it was, because the office's next question is
  // always whether the other caregiver can still submit for this shift. She
  // cannot: the row was retired on the way to this send.
  if (why === 'reassigned') {
    const who = trimmed(priorHolder) || 'the caregiver who held it before';
    return `New link sent — this is her first link for this shift. The link on it had gone to ${who} before the shift was reassigned, and has been retired.${tail}`;
  }
  const because = {
    none: ' There was no link for this shift before now.',
    expired: ' The earlier link had expired.',
    revoked: ' The earlier link had been revoked.',
  }[why] || '';
  return `New link sent — the earlier email no longer works.${because}${tail}`;
}

// "Valid until Sep 11, 2026, 2:30 PM PT." — Pacific, because that is the only
// clock the homes run on. Empty when the expiry could not be read.
export function validUntilSentence(validUntil) {
  const s = validUntil ? fmtLockAt(validUntil) : '';
  return s ? `Valid until ${s}.` : '';
}

function reopenedSentence(reopenedUntil) {
  const s = reopenedUntil ? fmtLockAt(reopenedUntil) : '';
  return s ? `The pay period was reopened until ${s}.` : '';
}

// ── THE PERIOD'S OWN CLOCK ──────────────────────────────────────────────────
//
// pay_period carries two locks and the portal reads BOTH: `status` ('open' or
// not) and `lock_at` (a timestamp that passes on its own). Every row on this
// database sits at status 'open' years into the future, so in practice a period
// "closes" when lock_at passes — the state timesheet-portal calls period_locked
// and the one the office met on 2026-09-09.
//
//   'none'   — no period row covers the shift (the trigger falls back to
//              shift_end + 24 h; nothing here can help that)
//   'closed' — status is not 'open': refused outright, as before
//   'lapsed' — status 'open' but lock_at has passed: the case that needs a
//              deliberate reopen before any link can work
//   'open'   — lock_at still ahead: a fresh link lives until it
//
// An unreadable lock_at is 'open' — this only ever stops a send on a date it can
// positively read as past, the same rule isUsableLink applies to valid_until.
export function periodLockState(period, nowMs = Date.now()) {
  if (!period) return 'none';
  if ((period.status || 'open') !== 'open') return 'closed';
  const t = period.lock_at ? new Date(period.lock_at).getTime() : NaN;
  if (Number.isNaN(t)) return 'open';
  return t <= nowMs ? 'lapsed' : 'open';
}

// How long a reopened period stays open: long enough for the caregiver standing
// in the office to submit today or tomorrow, short enough that the period is
// not quietly left open for a month. From NOW, not from the old lock — the old
// lock is in the past by definition.
export const REOPEN_HOURS = 48;

export function reopenLockAt(nowMs = Date.now()) {
  return new Date(nowMs + REOPEN_HOURS * 3600 * 1000).toISOString();
}

// What the office is shown before anything moves. It has to say the two things
// that make this a decision rather than a click: the reopen is period-wide, and
// it can cost a correction payment.
export function reopenWarningMessage(period) {
  const closed = period?.lock_at ? fmtLockAt(period.lock_at) : 'earlier';
  return `This pay period closed on ${closed}. Reopening it lets anyone in the period submit, and may mean a correction payment.`;
}

// Move the period's lock_at forward so the grace trigger has an open window to
// mint into. This is the ONE write to pay_period in the browser bundle, and it
// is guarded on the lock it was read at: of two people confirming a reopen at
// the same moment only one moves it, and the other is told rather than both
// stacking. Nothing else on the row is touched — status stays 'open', locked_at
// is left alone, and valid_until on timesheet_link is never written by anyone
// but the trigger.
//
// The record goes to activity_log (pay_period has no audit trigger, and
// audit_log is SELECT-only for the browser): who, which period, from what lock
// to what lock, for whose shift, and why.
async function reopenPayPeriod({ period, shift, staff, docNoun, reason, userEmail, nowMs = Date.now() }) {
  if (!period?.id) return { ok: false, reason: 'reopen_failed', detail: 'period has no id' };
  const newLockAt = reopenLockAt(nowMs);
  const { data, error } = await supabase
    .from('pay_period')
    .update({ lock_at: newLockAt })
    .eq('id', period.id)
    .eq('lock_at', period.lock_at)
    .select('id, lock_at');
  if (error) return { ok: false, reason: 'reopen_failed', detail: error.message };
  if (!Array.isArray(data) || data.length === 0) return { ok: false, reason: 'reopen_raced' };

  const who = `${trimmed(staff?.first_name)} ${trimmed(staff?.last_name)}`.trim() || 'a caregiver';
  await logActivity({
    action_type: 'pay_period_reopened',
    entity_type: 'PayPeriod',
    entity_id: period.id,
    user_email: userEmail || '',
    description:
      `Reopened pay period ${period.period_start} – ${period.period_end}: lock moved from ` +
      `${fmtLockAt(period.lock_at) || period.lock_at} to ${fmtLockAt(newLockAt)} to resend ${who}'s ` +
      `${trimmed(docNoun) || 'Timesheet'} link for ${shift?.service_date || 'an unknown date'}. ` +
      `Reason: ${trimmed(reason) || '(none given)'}`,
  });
  return { ok: true, lockAt: newLockAt };
}

// The link row the dispatcher just minted. Read back rather than trusted: the
// dispatcher's response carries no link id and echoes only what it ASKED for,
// and enforce_timesheet_link_grace overwrites valid_until on insert. The new row
// is the 'issued' row for this caregiver that was NOT on the shift before the
// mint (`knownIds`) — the rows retired a moment ago are still there, still
// carrying their dead valid_until, and must not be mistaken for it. Null when it
// cannot be found; the caller then omits the expiry rather than inventing one,
// and skips the delivery stamp rather than guessing which row to write.
async function readBackNewLink(assignmentId, staffId, knownIds) {
  try {
    const rows = await base44.entities.TimesheetLink.filter(
      { schedule_assignment_id: assignmentId }, '-valid_until', 50,
    );
    const fresh = (rows || []).filter(
      (l) => l && l.id && !knownIds.has(l.id) && l.status === 'issued'
        && (!staffId || !l.staff_id || l.staff_id === staffId),
    );
    const ms = (l) => (l?.valid_from ? new Date(l.valid_from).getTime() : 0);
    fresh.sort((a, b) => ms(b) - ms(a));
    return fresh[0] || null;
  } catch (e) {
    console.warn('[timesheetLinkResend] new-link read-back failed', e);
    return null;
  }
}

// ── RECORD THAT AN EMAIL WENT OUT ───────────────────────────────────────────
//
// After a CONFIRMED send — a provider id came back (mailExistingToken's
// messageId on reuse, result.resend_id on a mint), NOT merely that the call
// returned — stamp the two columns the Link column reads to show a re-send:
//
//   last_emailed_at  — when the token was most recently EMAILED, including
//                      re-sends of the same live token
//   email_count      — how many times it has been emailed (a plain +1)
//
// sent_at is deliberately NOT touched. It records when the token was ISSUED
// (PR #679), and a re-send reuses the same token; moving sent_at would destroy
// the record of when the caregiver first received the link. That gap is the very
// reason these columns exist — sent_at could not move, so a re-send was invisible
// and read as a failed one.
//
// Only ever reached after a confirmed send: a send with no provider id returns
// before this runs, so a FAILED send leaves BOTH columns untouched and the row
// still looks unsent and stays resendable.
//
// Best-effort. The email has already left; if this write fails the caregiver
// still got her link, so it is never reported as a send failure — the column
// simply lags until the next successful stamp or the next refetch. Guarded on the
// count it was read at so two sends racing cannot both write the same number; a
// lost guard is logged, not surfaced.
async function stampEmailed(link, nowMs = Date.now()) {
  if (!link?.id) return;
  const current = Number(link.email_count) || 0;
  try {
    // Guarded on the count it was read at (like retireBlockingLinks) so two sends
    // racing cannot both write the same number; `.select('id')` makes a lost guard
    // visible as zero rows rather than an error. A miss is logged, not surfaced —
    // the email already left, so this never becomes a send failure.
    const { data, error } = await supabase
      .from('timesheet_link')
      .update({ last_emailed_at: new Date(nowMs).toISOString(), email_count: current + 1 })
      .eq('id', link.id)
      .eq('email_count', current)
      .select('id');
    if (error) console.warn('[timesheetLinkResend] last_emailed_at stamp failed', error.message);
    else if (!Array.isArray(data) || data.length === 0) {
      console.warn('[timesheetLinkResend] last_emailed_at stamp raced — count moved under it');
    }
  } catch (e) {
    console.warn('[timesheetLinkResend] last_emailed_at stamp threw', e);
  }
}

// Title for the toast, in the LLC's own vocabulary.
export function resendOutcomeTitle({ mode, docNoun = 'Timesheet' } = {}) {
  const noun = trimmed(docNoun) || 'Timesheet';
  return mode === 'reused' ? `${noun} link sent again` : `New ${noun} link sent`;
}

// ── AND WHEN THERE IS NOTHING TO RE-SEND AND NOTHING YET TO MINT ────────────
//
// LEAD_HOURS in supabase/functions/issue-timesheet-links/index.ts, mirrored here
// only to say WHEN — never to decide anything. The issuer owns the window; this
// number turns "it goes out automatically" into a time the office can repeat to
// a caregiver on the phone, which is the difference between an answer and a
// brush-off.
export const LINK_LEAD_HOURS = 15;

// The job runs hourly, so the first run that can see a shift is the top of the
// hour at or after (start − 15 h). For the 7 AM starts the homes actually run,
// that lands on 4:00 PM the day before — the sentence the office already says
// out loud. It is computed rather than hardcoded so a 3 PM start is not told
// something false about its own link.
export function autoIssueAt(shiftStart) {
  const t = shiftStart ? new Date(shiftStart).getTime() : NaN;
  if (Number.isNaN(t)) return null;
  const earliest = t - LINK_LEAD_HOURS * 3600 * 1000;
  return new Date(Math.ceil(earliest / 3600000) * 3600000).toISOString();
}

// Said the same way at the button and at the send call, because they are the
// same fact. NOT "that shift hasn't started yet" — the office already knows
// that; what they do not know is that a link is coming and roughly when.
export function notDueYetRefusalMessage(shiftStart) {
  const at = autoIssueAt(shiftStart);
  const when = at ? ` For this shift that is around ${fmtDayTime(at)}.` : '';
  return `No link has been issued yet — it sends automatically at 4:00 PM the day before the shift.${when} Nothing was sent, and nothing was changed.`;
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

// The previous holder of a reassigned shift, for the confirmation. Best-effort:
// a name makes the message answerable on the phone, but not knowing it must
// never stop the send — the wording falls back without one.
async function staffDisplayName(staffId) {
  if (!staffId) return null;
  try {
    const s = await one('Staff', { id: staffId });
    const name = `${trimmed(s?.first_name)} ${trimmed(s?.last_name)}`.trim();
    return name || null;
  } catch (e) {
    console.warn('[timesheetLinkResend] prior holder lookup failed', e);
    return null;
  }
}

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
 * @param opts.reopenPeriod `{ confirmed: true, reason, userEmail }` — the
 *            office's explicit answer to a `needsReopen` result. Absent, a shift
 *            in a period whose lock_at has passed is NOT sent: the result comes
 *            back with `needsReopen: true` and the period, and nothing is written.
 * @returns {Promise<{ok: boolean, mode: 'reused'|'minted'|null, why: string|null,
 *                     reason: string|null, to: string|null, title: string,
 *                     message: string, needsReopen?: true, period?: object,
 *                     validUntil?: string|null, reopenedUntil?: string|null}>}
 *          `ok:false` always leaves the row resendable — nothing is latched.
 */
export async function resendTimesheetLink(row, opts = {}) {
  const assignmentId = row?.assignmentId;
  const docNoun = trimmed(row?.docNoun) || 'Timesheet';
  // Every refusal keeps its own words. `message: null` defers to
  // resendSkipMessage — the office-facing vocabulary that already covers every
  // reason code the issuer can return, so there is one wording, not two.
  // Set once the office's confirmed reopen has actually moved the period's
  // lock. A refusal AFTER that point must say so: the period is open now
  // whether or not the link went out, and the office needs to know that.
  let reopenedUntil = null;
  const refuse = (reason, message) => ({
    ok: false, mode: null, why: null, reason, to: null,
    title: `${docNoun} link not sent`,
    message: (message || resendSkipMessage(reason, docNoun))
      + (reopenedUntil ? ` ${reopenedSentence(reopenedUntil)} That stands even though nothing was sent.` : ''),
  });
  if (!assignmentId) throw new Error('Missing shift id.');
  // An orphan row is a TIMECARD with no schedule row behind it (#677). The row
  // builder falls back to the timecard's own id for assignmentId, so without
  // this the lookup below misses and the office is told to "refresh the board" —
  // a shift that does not exist cannot be refreshed into existence. There is no
  // shift to issue a link for, and the day still has to be paid, so the message
  // points at the two screens that can actually close the row.
  if (row?.noShift === true) {
    return refuse('no_shift',
      `This timecard has no shift on the schedule behind it, so there is no shift to send a link for. Nothing was sent — add the shift on Scheduling, or approve the hours as they stand on Timecard Approval.`);
  }

  const ctx = await loadContext(assignmentId);
  if (ctx.fail) return refuse(ctx.fail, null);
  const { shift, facility, sender, staff } = ctx;

  // ── THE REFUSALS, RE-CHECKED AGAINST THE DATABASE ─────────────────────────
  // /timesheets guards cancelled at the button too, and deliberately so: this is
  // the same rule read off the CURRENT schedule_assignment rather than a cached
  // screen row, so a shift cancelled since the page loaded cannot be mailed a
  // link. (The not-yet-started rule is the same shape but has to wait until the
  // links are known — see below.)
  if (isCancelledShift(shift)) {
    return refuse('shift_cancelled',
      `That shift was cancelled, so no ${docNoun.toLowerCase()} is owed for it and no link was sent.`);
  }

  // A finalized period (status not 'open') must never be re-opened by a link —
  // the same gate the issuer applies to every targeted send, and the trigger
  // would not honour its lock_at anyway. A period that is still 'open' but whose
  // lock_at has PASSED is a different thing and is decided below, once every
  // refusal that does not depend on the clock has had its say.
  const period = await one('PayPeriod', {
    period_start: { $lte: shift.service_date }, period_end: { $gte: shift.service_date },
  });
  const lockState = periodLockState(period);
  if (lockState === 'closed') return refuse('period_closed', null);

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

  // ── THE ONE REFUSAL THAT DEPENDS ON THE CLOCK ─────────────────────────────
  // Below the link lookup, and only when the lookup came back empty. A shift
  // that has not started and has NO token yet must wait for the issuer: minting
  // here would hand her a token the scheduled run then supersedes, which is the
  // dead-email-in-the-inbox problem this whole line of work removes. A shift
  // that has not started and DOES hold a live token has no such exposure — the
  // re-send below writes nothing — so it falls through and is re-sent.
  //
  // Read off the CURRENT schedule_assignment, not the cached screen row, for the
  // same reason the cancelled check above is.
  if (!choice.link) {
    const dueRow = { scheduledStart: shift.shift_start, scheduledEnd: shift.shift_end, workDate: shift.service_date };
    if (shiftDueState(dueRow) === DUE_NOT_YET) {
      return refuse('not_due_yet', notDueYetRefusalMessage(shift.shift_start));
    }
  }

  // What stands between this caregiver and a mint, decided BEFORE the period
  // question so that a shift which must be refused anyway (a used link, a live
  // link that was somehow passed over) is refused without ever asking the office
  // to reopen a payroll for it.
  const blockers = choice.link ? null : classifyMintBlockers(links, { staffId: shift.staff_id });
  if (blockers?.blockedBy === 'used') {
    const priorName = blockers.reassignedFrom
      ? await staffDisplayName(blockers.reassignedFrom) : null;
    return refuse('link_already_used', priorName
      ? `This shift's link was already used by ${priorName}, who held the shift before it was reassigned — her ${docNoun.toLowerCase()} is the one on file for it. Nothing was sent; move or reject that timecard on Timecard Approval first.`
      : `This shift's link has already been used to submit, but no timecard is on file against it. Nothing was sent — this shift needs looking at before another link goes out.`);
  }
  if (blockers?.blockedBy === 'own_live') {
    // Unreachable by construction (chooseResendLink would have re-sent it), and
    // reported rather than worked around: the alternative is revoking a token
    // she is holding, which is the harm this module was written to stop.
    return refuse('live_link_not_reused',
      `Her link for this shift is still live, so nothing was replaced and nothing was sent. Refresh the page and press Resend link again.`);
  }

  // ── THE PERIOD GATE ───────────────────────────────────────────────────────
  // Applies to BOTH paths. A live token re-sent into a lapsed period opens a
  // page that says "period closed" — that is precisely what happened on
  // 2026-09-09 after the links had been extended by hand — and a token minted
  // into one is born expired (see the header). Neither is a send that helps, so
  // neither is made until the office has confirmed the reopen, with a reason.
  if (lockState === 'lapsed') {
    const answer = opts?.reopenPeriod;
    if (answer?.confirmed !== true) {
      return {
        ok: false, needsReopen: true, mode: null, why: choice.why, reason: 'period_lock_lapsed', to: null,
        period: {
          id: period.id, period_start: period.period_start, period_end: period.period_end, lock_at: period.lock_at,
        },
        title: 'This pay period has closed',
        message: reopenWarningMessage(period),
      };
    }
    const reopened = await reopenPayPeriod({
      period, shift, staff, docNoun, reason: answer.reason, userEmail: answer.userEmail,
    });
    if (!reopened.ok) {
      return refuse(reopened.reason, reopened.reason === 'reopen_raced'
        ? 'Someone else changed this pay period at the same moment, so it was not reopened here and nothing was sent. Refresh the page and try again.'
        : `The pay period could not be reopened${reopened.detail ? ` (${reopened.detail})` : ''}, so no link was sent — it would have been dead on arrival. Nothing was changed.`);
    }
    reopenedUntil = reopened.lockAt;
  }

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
    // Confirmed (mailExistingToken required a provider id). Record the re-send on
    // the link — last_emailed_at moves to now, email_count += 1 — WITHOUT touching
    // sent_at, so the Link column can show "Re-sent …" while still reading the
    // original issue time. See stampEmailed.
    await stampEmailed(choice.link);
    const hadPriorSend = !!choice.link.sent_at;
    return {
      ok: true, mode: 'reused', why: 'reusable', reason: null, to: sendResult.to,
      validUntil: choice.link.valid_until || null, reopenedUntil,
      title: resendOutcomeTitle({ mode: 'reused', docNoun }),
      message: resendOutcomeMessage({
        mode: 'reused', hadPriorSend, validUntil: choice.link.valid_until || null, reopenedUntil,
      }),
    };
  }

  // ── MINT ──────────────────────────────────────────────────────────────────
  // Nothing usable exists, so a new token is the only option. This goes through
  // the UNCHANGED dispatcher, which owns token generation, the valid_until the
  // grace trigger stamps, the ceiling and the send-failure alert.
  //
  // First, clear what the dispatcher would refuse around. Without this the mint
  // dies on link_exists and the office is told a link "was already issued" for a
  // shift whose caregiver has none — see classifyMintBlockers.
  if (blockers.retire.length) {
    const retired = await retireBlockingLinks(blockers.retire);
    if (!retired.ok) {
      return refuse(retired.reason, retired.reason === 'retire_raced'
        ? 'Someone else was sending this link at the same moment. Nothing was sent — refresh the page and check the Link column before trying again.'
        : `The dead link on this shift could not be retired, so no new one was issued. Nothing was sent or revoked. Try again shortly.`);
    }
  }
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
  // A shift that was reassigned is not a link that expired, and the office is
  // told which it was. chooseResendLink cannot see the difference — it filters
  // the other caregiver's row out before it decides — so the retire list is what
  // names it.
  const why = blockers.reassignedFrom ? 'reassigned' : choice.why;
  const priorHolder = blockers.reassignedFrom
    ? await staffDisplayName(blockers.reassignedFrom) : null;

  // The window the trigger actually gave the new link. If it is already in the
  // past the email has gone out with a dead token — the failure this change
  // exists to make impossible — and the office must hear THAT, not "sent".
  // Reachable only if the period lock is still behind us after everything above
  // (no period row covers the date, or the lock moved under us), and reported as
  // a failure so the row stays resendable.
  const knownIds = new Set((links || []).map((l) => l?.id).filter(Boolean));
  const newLink = await readBackNewLink(assignmentId, shift.staff_id, knownIds);
  const validUntil = newLink?.valid_until || null;
  // The dispatcher owns sent_at + resend_email_id, but knows nothing of the
  // office Resend button's delivery columns, so stamp them here on the row it just
  // created. We are past the resend_id check, so the email is confirmed; a fresh
  // row starts at email_count 0, so this reads 1. Stamp before the born-expired
  // check below: that email still reached her inbox and still has to be counted.
  if (newLink) await stampEmailed(newLink);
  const untilMs = validUntil ? new Date(validUntil).getTime() : NaN;
  if (!Number.isNaN(untilMs) && untilMs <= Date.now()) {
    return refuse('link_born_expired',
      `A new link went out, but it is already expired — the ${docNoun.toLowerCase()} window on it ended ${fmtLockAt(validUntil)}. ` +
      (period
        ? `The pay period ${period.period_start} – ${period.period_end} locks at ${fmtLockAt(period.lock_at) || 'an unknown time'}; that lock has to be moved before a link can work.`
        : 'No pay period covers this date, so the link only got the 24 hours after the shift ended.'));
  }

  return {
    ok: true, mode: 'minted', why, reason: null,
    to: result?.to || trimmed(staff.contact_email) || null,
    validUntil, reopenedUntil,
    title: resendOutcomeTitle({ mode: 'minted', docNoun }),
    message: resendOutcomeMessage({ mode: 'minted', why, priorHolder, validUntil, reopenedUntil }),
  };
}
