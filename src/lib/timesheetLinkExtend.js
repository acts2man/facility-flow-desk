// "Extend deadline" on the /timesheets Past due tab.
//
// WHY THIS EXISTS. "Resend link" inserts a NEW timesheet_link row, and two
// BEFORE INSERT triggers own valid_until on insert. For a shift whose pay period
// is no longer 'open', enforce_timesheet_link_grace falls back to
// shift_end + 24 h, which is already in the past: the link is born expired.
// Links resent on 10/02 still read "Expired Oct 4".
//
// WHAT IT CALLS. Two RPCs, both finance-only (has_finance_access(), 42501
// otherwise) — see supabase/migrations/20261005200639_extend_timesheet_links.sql:
//   preview_extend_timesheet_links(ids)              read-only, nothing written
//   extend_timesheet_links(ids, valid_until, reason) the write
// The database decides everything (used links skipped, someone else's link never
// revived, never shortened, 14-day cap, one audit row per link). This module only
// shapes the call and the words on the screen.
//
// WHAT IT NEVER DOES. Email anyone. "Resend link" stays the one button that
// emails; once a link is live again, Resend re-sends that same token.
import { supabase } from '@/lib/supabaseClient';

export const MAX_DAYS_OUT = 14;
export const MIN_REASON_LENGTH = 3;
const LA_TZ = 'America/Los_Angeles';

export const ALREADY_PAID_WARNING =
  'Already paid this period. Signing this timesheet must not create another payment.';

// ── Pacific wall time <-> instant ───────────────────────────────────────────
// The picker is an <input type="datetime-local">, which has no timezone. The
// office means Pacific whatever the laptop is set to, so the value is read as
// Pacific wall time here rather than by the browser.

function laParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LA_TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

/** 'YYYY-MM-DDTHH:mm' read as Pacific wall time -> ISO instant, or null. */
export function laLocalToIso(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle the offset across a DST change.
  let guess = wallAsUtc;
  for (let i = 0; i < 2; i += 1) {
    const p = laParts(guess);
    const shown = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
    guess += wallAsUtc - shown;
  }
  return new Date(guess).toISOString();
}

/** Instant -> 'YYYY-MM-DDTHH:mm' in Pacific wall time, for the picker. */
export function isoToLaLocal(instant) {
  const ms = new Date(instant).getTime();
  if (Number.isNaN(ms)) return '';
  const p = laParts(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** Default deadline: 3 days from now at 11:59 PM Pacific. */
export function defaultDeadlineLocal(nowMs = Date.now()) {
  return `${isoToLaLocal(nowMs + 3 * 86_400_000).slice(0, 10)}T23:59`;
}

/**
 * Same rules the RPC enforces, checked first so the person sees the problem
 * before pressing anything. The database still re-checks every one.
 * Returns null when fine, else a sentence.
 */
export function validateExtend({ deadlineLocal, reason, count }, nowMs = Date.now()) {
  if (!count) return 'Pick at least one shift.';
  const iso = laLocalToIso(deadlineLocal);
  if (!iso) return 'Pick a new deadline.';
  const ms = new Date(iso).getTime();
  if (ms <= nowMs) return 'The new deadline must be in the future.';
  if (ms > nowMs + MAX_DAYS_OUT * 86_400_000) return `The new deadline cannot be more than ${MAX_DAYS_OUT} days from now.`;
  if (String(reason || '').trim().length < MIN_REASON_LENGTH) return 'A reason is required.';
  return null;
}

// ── What each row will do / did ─────────────────────────────────────────────

export const PLAN_TEXT = {
  extend: 'Extend',
  create: 'Create a link (none exists)',
  skip_used: 'Skip — already submitted (used link)',
  skip_has_timecard: 'Skip — caregiver already has a timecard for this day',
  skip_not_ended: 'Skip — shift has not ended',
  skip_cancelled: 'Skip — shift cancelled',
  skip_no_caregiver: 'Skip — nobody on this shift',
  skip_not_found: 'Skip — not on the schedule',
  skip_no_llc: 'Skip — home has no LLC',
  skip_no_issued_link: 'Skip — no live link for this caregiver (use Resend link)',
};

export const RESULT_TEXT = {
  extended: 'Extended',
  created: 'Link created',
  skipped_used: 'Skipped — already submitted',
  skipped_has_timecard: 'Skipped — timecard already exists',
  skipped_not_ended: 'Skipped — shift has not ended',
  skipped_already_later: 'Skipped — already valid past that date',
  skipped_cancelled: 'Skipped — shift cancelled',
  skipped_no_caregiver: 'Skipped — nobody on this shift',
  skipped_not_found: 'Skipped — not on the schedule',
  skipped_no_llc: 'Skipped — home has no LLC',
  skipped_no_issued_link: 'Skipped — no live link for this caregiver',
};

export const planWillWrite = (plan) => plan === 'extend' || plan === 'create';

/**
 * The portal refuses EVERY submission for a shift whose pay period is not
 * 'open' or whose lock_at has passed, whatever the link says
 * (supabase/functions/timesheet-portal: periodLocked). Extending the link does
 * not change that. Returns a warning sentence, or null.
 */
export function periodWarning(row, deadlineIso, nowMs = Date.now()) {
  if (!row?.period_status) return null;
  const lockMs = row.period_lock_at ? new Date(row.period_lock_at).getTime() : NaN;
  if (row.period_status !== 'open') {
    return 'Pay period is closed. The caregiver portal refuses every submission for it whatever the link says, so extending will not let this caregiver sign. Use Enter for caregiver, or reopen the period first.';
  }
  if (!Number.isNaN(lockMs) && lockMs <= nowMs) {
    return 'Pay period lock has passed. The portal refuses submissions until the period is reopened (Resend link offers that), whatever the link says.';
  }
  const deadlineMs = deadlineIso ? new Date(deadlineIso).getTime() : NaN;
  if (!Number.isNaN(lockMs) && !Number.isNaN(deadlineMs) && deadlineMs > lockMs) {
    return 'The pay period locks before this deadline; the portal stops accepting at the lock.';
  }
  return null;
}

// ── RPCs ────────────────────────────────────────────────────────────────────

function friendly(error) {
  if (error?.code === '42501') return 'Only finance users can extend timesheet link deadlines.';
  return error?.message || String(error);
}

export async function previewExtend(assignmentIds) {
  const { data, error } = await supabase.rpc('preview_extend_timesheet_links', {
    p_assignment_ids: assignmentIds,
  });
  if (error) throw new Error(friendly(error));
  return data || [];
}

export async function extendLinks(assignmentIds, deadlineIso, reason) {
  const { data, error } = await supabase.rpc('extend_timesheet_links', {
    p_assignment_ids: assignmentIds,
    p_valid_until: deadlineIso,
    p_reason: String(reason || '').trim(),
  });
  if (error) throw new Error(friendly(error));
  return data || [];
}
