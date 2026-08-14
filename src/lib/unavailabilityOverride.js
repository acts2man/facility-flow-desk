// ============================================================================
// Approved-unavailability override — error detection, role gate, and the retry
// wrapper the scheduling board uses to turn a raw Postgres block into a decision.
//
// THE DATABASE IS THE AUTHORITY HERE, NOT THIS FILE.
// ----------------------------------------------------------------------------
// public.schedule_assignment carries a BEFORE INSERT OR UPDATE OF (staff_id,
// service_date, status, unavailability_override) trigger,
// block_schedule_for_unavailability(), which refuses to roster a caregiver on a
// day covered by an APPROVED time_off notice unless the row also carries
// unavailability_override = true with a reason. That trigger is the single
// source of truth: it sees notices created a second ago, it cannot be raced by a
// stale client cache, and it applies to every writer (this UI, the legacy v7
// board, SQL, edge functions).
//
// So the board no longer pre-empts it with a client-side check. It attempts the
// write, and if the trigger says no, it explains why and offers the override.
//
// THE TWO ERRORS
// ----------------------------------------------------------------------------
//   23514  check_violation       — blocked. Either the trigger's own
//                                  "<Name> is unavailable … (approved)" raise,
//                                  OR chk_unavailability_override_reason when a
//                                  reason shorter than 10 characters is sent.
//                                  Only the first is offerable as an override,
//                                  hence the message test alongside the code.
//   42501  insufficient_privilege — the trigger accepted the override attempt but
//                                  can_override_unavailability() returned false.
//                                  There is no retry for this; the user simply
//                                  is not allowed. Say so plainly.
//
// THE ROLE GATE IS A MIRROR, NOT A GATE
// ----------------------------------------------------------------------------
// canOverrideUnavailability() below reproduces the SECURITY DEFINER function
// public.can_override_unavailability() so the UI can HIDE an override button
// somebody cannot use — dangling it in front of them and then failing is worse
// than never offering it. It is deliberately NOT the enforcement point: the DB
// enforces, and a client that gets this wrong still gets a 42501. Keep the role
// list in step with the SQL if the SQL ever changes.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { STATUS } from '@/lib/unavailability';

// Postgres SQLSTATEs raised by the trigger / the table CHECK.
export const BLOCK_CODE = '23514'; // check_violation
export const DENIED_CODE = '42501'; // insufficient_privilege

// chk_unavailability_override_reason: length(btrim(reason)) >= 10.
export const MIN_REASON_LEN = 10;

// Functional roles can_override_unavailability() accepts. compliance_manager is
// the functional-role key for the "Team Lead" seat (see ROLE_LABELS in
// lib/permissions.js), which is why the user-facing copy says "Team Lead".
export const OVERRIDE_ROLES = new Set([
  'compliance_manager',
  'home_director',
  'executive_director',
  'app_manager',
]);

// Shown verbatim on a 42501, and in place of the modal for anyone whose role
// fails the mirror check below.
export const NO_PERMISSION_MESSAGE =
  'Only a Team Lead, Home Director, or executive can schedule someone on approved time off. Ask one of them to place this shift.';

// True when this Supabase error is the trigger refusing an un-overridden shift.
// Both halves matter: 23514 alone also covers the reason-length CHECK (and any
// other check on the table), which is NOT something an override dialog can fix.
export function isUnavailabilityBlock(err) {
  if (!err || err.code !== BLOCK_CODE) return false;
  const text = `${err.message || ''} ${err.details || ''} ${err.hint || ''}`.toLowerCase();
  return text.includes('is unavailable');
}

// True when the write was refused because the user may not override at all.
export function isOverrideDenied(err) {
  if (!err) return false;
  if (err.code === DENIED_CODE) return true;
  // Belt and braces: PostgREST occasionally surfaces the raise text without the
  // SQLSTATE. The trigger's wording is fixed, so match it.
  return /permission to override an approved unavailability/i.test(err.message || '');
}

// Mirror of public.can_override_unavailability(). `user.role === 'admin'` (or
// is_admin) is the coarse platform admin — the same check schedulingCaps makes.
export function canOverrideUnavailability({ functionalRole, additionalRoles, user } = {}) {
  if (user?.is_admin || user?.role === 'admin') return true;
  if (functionalRole && OVERRIDE_ROLES.has(functionalRole)) return true;
  return (additionalRoles || []).some((r) => OVERRIDE_ROLES.has(r));
}

// A typed reason long enough for chk_unavailability_override_reason to accept.
export function isValidOverrideReason(reason) {
  return String(reason || '').trim().length >= MIN_REASON_LEN;
}

// The APPROVED notice that covers (staffId, serviceDate) — the same row the
// trigger found. Read AFTER the block, not before it: this is for explaining the
// refusal, never for predicting one. Returns null when nothing covers the date
// (a notice withdrawn in the intervening moment) so the modal degrades to the
// caregiver name and date it already has.
export async function fetchBlockingNotice(staffId, serviceDate) {
  if (!staffId || !serviceDate) return null;
  const { data, error } = await supabase
    .from('time_off')
    .select('id,staff_id,reason,note,starts_on,ends_on,status')
    .eq('staff_id', staffId)
    .eq('status', STATUS.ACKNOWLEDGED)
    .lte('starts_on', serviceDate)
    .or(`ends_on.is.null,ends_on.gte.${serviceDate}`)
    .order('starts_on', { ascending: true })
    .limit(1);
  if (error) return null; // explanatory read only — never turn it into a failure
  return (data || [])[0] || null;
}

/**
 * Attempt a schedule_assignment write; if the trigger blocks it, offer the
 * override and retry ONCE with the override columns set.
 *
 * `run(overrideFields)` is called with `{}` first and, on a retry, with
 * `{ unavailability_override: true, unavailability_override_reason: <reason> }`.
 * The caller merges those into its own payload. _by / _at / _time_off_id are
 * never sent — the trigger stamps all three.
 *
 * @param {object}   o
 * @param {Function} o.run             (overrideFields) => Promise<any>
 * @param {boolean}  o.canOverride     result of canOverrideUnavailability()
 * @param {Function} o.requestOverride (err) => Promise<string|null> — opens the
 *                                     modal, resolves with the typed reason or
 *                                     null when the user backs out
 * @param {Function} [o.onDenied]      (message) => void — told once when the user
 *                                     may not override (either role check)
 * @returns {Promise<{ok: boolean, data?: any, blocked?: boolean, denied?: boolean}>}
 *          ok:false means nothing was written and the caller should stop quietly
 *          — the user has already been told why.
 */
export async function attemptWithOverride({ run, canOverride, requestOverride, onDenied }) {
  try {
    return { ok: true, data: await run({}) };
  } catch (err) {
    if (isOverrideDenied(err)) {
      onDenied?.(NO_PERMISSION_MESSAGE);
      return { ok: false, denied: true };
    }
    if (!isUnavailabilityBlock(err)) throw err; // a real failure — let it surface
    // Blocked, but this user could never carry it through. Say so instead of
    // opening a dialog whose only button they are not allowed to press.
    if (!canOverride) {
      onDenied?.(NO_PERMISSION_MESSAGE);
      return { ok: false, blocked: true, denied: true };
    }
    const reason = await requestOverride(err);
    if (!reason) return { ok: false, blocked: true }; // backed out — write nothing
    try {
      const data = await run({
        unavailability_override: true,
        unavailability_override_reason: String(reason).trim(),
      });
      return { ok: true, data };
    } catch (retryErr) {
      // The role check lives in the DB; a user whose grant changed mid-session
      // lands here rather than in the branch above.
      if (isOverrideDenied(retryErr)) {
        onDenied?.(NO_PERMISSION_MESSAGE);
        return { ok: false, denied: true };
      }
      throw retryErr;
    }
  }
}
