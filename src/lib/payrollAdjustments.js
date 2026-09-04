// ============================================================================
// Payroll adjustments — the data layer behind the "Adjustment" row action on
// Timecard Approval and Timesheets.
//
// A row in staff_payroll_adjustment is money. generate_disbursement_batch reads
// unapplied rows and folds them into disbursement_entry.net_disbursement — it
// NEVER touches gross_disbursement, which stays rate x days and remains the 1099
// figure. See supabase/migrations/20260803000000_payroll_adjustments_in_payout.sql.
//
// Two rules this module exists to enforce on the client side:
//
//   1. llc_id is REQUIRED, and it must be an LLC the caregiver actually works.
//      Matching is (staff_id, llc_id) — an adjustment pinned to an LLC they never
//      work can never be taken by any batch, so it silently rots forever. The
//      picker is therefore built from real scheduled/worked days, not from the
//      full LLC list.
//
//   2. taxable_1099 is DERIVED from adjustment_type and is never sent from here.
//      The database owns it (BEFORE trigger + CHECK constraint). There is
//      deliberately no UI control for it.
//
// TWO WRITE PATHS, AND WHY
//   • createAdjustment()      — the DOLLAR path. The user types an amount; this
//     module inserts the row. Deduction, Reimbursement and dollar Bonus.
//   • createExtraDaysPayout() — the DAY path. The user types DAYS and the
//     SERVER does the money, via the create_extra_days_payout RPC. The people
//     who authorise these (Team Leads, Home Directors) cannot see pay rates, so
//     the rate must never reach the browser — not in a response, not to be
//     multiplied here. This module therefore sends days and reads back a
//     message; it never computes, requests, or receives an amount.
//
// GAS / TRANSPORTATION IS A PRESET, NOT A TYPE
//   Caregivers sometimes drive a resident to an appointment in their own car and
//   SSC pays them for the fuel. That is a REIMBURSEMENT — SSC repaying a business
//   expense, correctly off the 1099 — so it is a REASON under the existing
//   reimbursement type, never a fifth adjustment_type. Adding a type would mean
//   extending spa_derive_taxable_1099 and its CHECK constraint, i.e. risking the
//   tax treatment of every row, to name something the type system already covers.
//
//   It exists because the dialog made the wrong choice the easy one: with no
//   labelled option, one was filed as a DEDUCTION of -$50 ("...approved by Mark
//   for $50 gas money"), which would have taken $50 off the check instead of
//   adding $50 to it — a $100 swing against the caregiver, caught in the database
//   before payout. Hence also ADJUSTMENT_MODES.direction and previewLine(), which
//   put the direction of the money in front of the user before they save.
// ============================================================================

import { base44 } from '@/api/base44Client';
import { supabase } from '@/lib/supabaseClient';
import { todayLA } from '@/lib/dateLA';
import { pickDefaultPeriod } from '@/lib/timesheetsData';

/**
 * The gas-money preset. A REASON, filed under adjustment_type 'reimbursement'.
 * Named here so the form, the guards and the tests all point at one string.
 */
export const GAS_REASON = 'gas_transportation';

/**
 * Amounts that come up most often for a gas reimbursement. A HINT the user can
 * take or ignore — the amount field stays free text, because the figure follows
 * the trip and varies every time. Never render these as the only choices.
 */
export const GAS_SUGGESTED_AMOUNTS = [50, 65];

// The reason list. Free text is only reachable through "Other", so the common
// cases stay consistent enough to report on later.
// `type` pre-selects the matching mode; null means "either, ask the user".
export const ADJUSTMENT_REASONS = [
  { value: 'lyft_uber_ride',     label: 'Lyft/Uber ride',      type: 'deduction' },
  { value: 'tb_test_fee',        label: 'TB test fee',         type: 'deduction' },
  { value: 'health_screening',   label: 'Health screening fee', type: 'deduction' },
  { value: 'cpr_training_fee',   label: 'CPR training fee',    type: 'deduction' },
  { value: 'equipment',          label: 'Equipment',           type: 'deduction' },
  { value: 'overpayment_recovery', label: 'Overpayment recovery', type: 'deduction' },
  { value: GAS_REASON,           label: 'Gas / Transportation', type: 'reimbursement' },
  { value: 'bonus',              label: 'Bonus',               type: 'addition'  },
  { value: 'other',              label: 'Other',               type: null        },
];

export function reasonLabel(value) {
  return ADJUSTMENT_REASONS.find(r => r.value === value)?.label || value || '';
}

/**
 * Reasons that cannot be filed on a bare label.
 *
 * "Other" has no meaning without one. Gas / Transportation has a different
 * problem: months later somebody has to justify a cash payment to a contractor
 * as a business expense, and "Gas / Transportation — $50" justifies nothing. The
 * trip and the person who approved it are what make it defensible, so the form
 * asks for them rather than hoping.
 */
export function reasonRequiresNote(value) {
  return value === 'other' || value === GAS_REASON;
}

// Day-entry bounds. These MIRROR the RPC's own checks (> 0, <= 14) so the form
// can refuse an obviously bad figure without a round trip; the server rejection
// remains the real gate. Halves are allowed because a half day is a real shift.
export const EXTRA_DAYS_MIN = 0.5;
export const EXTRA_DAYS_MAX = 14;
export const EXTRA_DAYS_STEP = 0.5;

/**
 * "2 days" / "1 day" / "1.5 days" — the ONLY figure a viewer without
 * canViewPayRates may be shown for a day-entered row. Never accompanied by a
 * derived rate.
 */
export function daysLabel(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const text = Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
  return `${text} day${n === 1 ? '' : 's'}`;
}

/** True when this adjustment row was entered as days rather than dollars. */
export function isDaysBased(row) {
  return row?.days_count !== null && row?.days_count !== undefined;
}

// ── The four modes, and which way each one moves the money ──────────────────
//
// `type` is the adjustment_type actually written; 'extra_days' and 'bonus' both
// write 'addition' but take different code paths (RPC vs direct insert).
//
// `direction` is 'more' or 'less' — what happens to the CHECK. It lives here
// rather than in the dialog so the words on the buttons, the sentence in the
// preview and the tests all read from one table and cannot drift apart. This is
// the whole countermeasure to the -$50 gas entry: nothing about "reimbursement"
// tells an office user which way the money goes, so the table says it outright.
export const ADJUSTMENT_MODES = [
  {
    key: 'deduction',
    type: 'deduction',
    label: 'Deduction',
    direction: 'less',
    directionText: 'Takes money OFF their check',
    help: 'Recovers money SSC advanced. Reduces the check, not their earnings — it stays off the 1099.',
  },
  {
    key: 'reimbursement',
    type: 'reimbursement',
    label: 'Reimbursement',
    direction: 'more',
    directionText: 'ADDS money to their check',
    help: 'Repays what they spent for SSC — supplies for the home, gas for a resident trip. Not earnings, so it stays off the 1099.',
  },
  {
    key: 'bonus',
    type: 'addition',
    label: 'Bonus (dollars)',
    direction: 'more',
    directionText: 'ADDS money — and it IS on their 1099',
    help: 'Extra pay entered as a dollar figure. Counts as contractor income and goes on the 1099.',
  },
  {
    key: 'extra_days',
    type: 'addition',
    label: 'Extra Days Payout',
    direction: 'more',
    directionText: 'ADDS days × their rate — and it IS on their 1099',
    help: 'Discretionary compensation for days they did not work. Enter DAYS — the system applies their daily rate. Counts as contractor income and goes on the 1099.',
  },
];

/** One mode by key, falling back to the first (Deduction) for an unknown key. */
export function modeByKey(key) {
  return ADJUSTMENT_MODES.find(m => m.key === key) || ADJUSTMENT_MODES[0];
}

/** The mode a reason implies, or null when the reason does not pick one. */
export function modeForReason(value) {
  const type = ADJUSTMENT_REASONS.find(r => r.value === value)?.type;
  if (!type) return null;
  // 'addition' is ambiguous between the two addition modes; a reason only ever
  // means the DOLLAR one, since the day path has no reason list.
  if (type === 'addition') return 'bonus';
  return ADJUSTMENT_MODES.find(m => m.key === type)?.key || null;
}

/**
 * The sentence shown before save: which way the money moves, in dollars (or in
 * days on the day path, where no dollar figure may reach this browser).
 *
 * Returns null while the figure is missing or invalid — there is nothing
 * truthful to say yet, and a preview that says "$0.00 more" is worse than none.
 */
export function previewLine({ name, mode, amount, days }) {
  const meta = modeByKey(mode);
  const who = (name || '').trim() || 'This caregiver';

  if (meta.key === 'extra_days') {
    const n = Number(days);
    if (!Number.isFinite(n) || n <= 0) return null;
    return `${who} will receive ${daysLabel(n)} at their daily rate more on this check.`;
  }

  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  const figure = `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `${who} will receive ${figure} ${meta.direction} on this check.`;
}

/**
 * The current pay period and the one after it.
 * The "next" period is only offered when a real pay_period row exists for it —
 * we never invent a period by adding 14 days, because the anchor lives in
 * pay_cycle_setting and inventing one could pin an adjustment to a window the
 * batch will never run for.
 */
export async function getAdjustmentPeriods() {
  const periods = await base44.entities.PayPeriod.list('period_start', 500) || [];
  const today = todayLA();
  const current = pickDefaultPeriod(periods, today);
  if (!current) return { current: null, next: null, all: periods };
  const idx = periods.findIndex(p => p.id === current.id);
  const next = idx >= 0 && idx + 1 < periods.length ? periods[idx + 1] : null;
  return { current, next, all: periods };
}

/**
 * LLCs this caregiver actually works, drawn from the current AND next pay period.
 *
 * Sources are UNIONed on purpose:
 *   • schedule_assignment — what they are rostered for (covers the next period,
 *     which has no timecards yet).
 *   • timecard            — what they actually worked (covers someone who picked
 *     up a shift that was never put on the schedule; excluding their LLC would
 *     block a legitimate adjustment).
 *
 * Returns [{ llcId, llcName, days, source }] sorted by most days first, so the
 * LLC they work most is the natural default.
 */
export async function getWorkedLlcOptions(staffId, { current, next } = {}) {
  if (!staffId || !current) return [];
  const from = current.period_start;
  const to = (next?.period_end) || current.period_end;

  const [assignments, timecards, facilities, llcSenders] = await Promise.all([
    base44.entities.ScheduleAssignment.filter(
      { staff_id: staffId, service_date: { $gte: from, $lte: to } }, 'service_date', 2000,
    ),
    base44.entities.Timecard.filter(
      { staff_id: staffId, work_date: { $gte: from, $lte: to } }, 'work_date', 2000,
    ),
    base44.entities.Facility.list('display_name', 2000),
    base44.entities.LlcSender.list('llc_id', 500),
  ]);

  const facById = {};
  (facilities || []).forEach(f => { facById[f.id] = f; });
  const llcNameById = {};
  (llcSenders || []).forEach(l => { if (l.llc_id && l.display_name) llcNameById[l.llc_id] = l.display_name; });

  // Count DISTINCT dates per LLC so a scheduled day and its timecard are not
  // counted twice.
  const datesByLlc = new Map();
  const sourceByLlc = new Map();
  const note = (llcId, date, src) => {
    if (!llcId || !date) return;
    if (!datesByLlc.has(llcId)) datesByLlc.set(llcId, new Set());
    datesByLlc.get(llcId).add(date);
    const prev = sourceByLlc.get(llcId);
    sourceByLlc.set(llcId, !prev || prev === src ? src : 'both');
  };

  (assignments || []).forEach(a => note(facById[a.facility_id]?.llc_id, a.service_date, 'scheduled'));
  (timecards || []).forEach(t => note(facById[t.facility_id]?.llc_id, t.work_date, 'worked'));

  return Array.from(datesByLlc, ([llcId, dates]) => ({
    llcId,
    llcName: llcNameById[llcId] || llcId,
    days: dates.size,
    source: sourceByLlc.get(llcId),
  })).sort((a, b) => b.days - a.days || a.llcName.localeCompare(b.llcName));
}

/**
 * This caregiver's outstanding (unapplied) adjustments, newest first, so the
 * dialog can show them and nobody adds the same Lyft ride twice.
 *
 * Deliberately NOT filtered by period: an unapplied adjustment from a closed
 * period is still outstanding — the calc rolls it forward until it is taken.
 */
export async function getOutstandingAdjustments(staffId) {
  if (!staffId) return [];
  const rows = await base44.entities.StaffPayrollAdjustment.filter(
    { staff_id: staffId, applied: false }, '-created_at', 200,
  );
  return rows || [];
}

// The adjustment_type values the DOLLAR path may write, matching the table's
// CHECK constraint. 'addition' here is the dollar Bonus; an Extra Days Payout is
// also stored as 'addition' but goes through the RPC, never this function.
const DOLLAR_TYPES = ['deduction', 'reimbursement', 'addition'];

/**
 * Create one adjustment from a DOLLAR amount.
 *
 * `amount` arrives as a POSITIVE number from the form; deductions are stored
 * NEGATIVE, matching every row already on file (-26.96, -350.00, ...) and the
 * calc, which simply sums amounts onto gross. Reimbursements and bonuses are
 * stored positive.
 *
 * taxable_1099 is NOT sent. The database derives it from adjustment_type.
 */
export async function createAdjustment({
  staffId, llcId, type, amount, reason, note, period, approvedBy,
}) {
  if (!staffId) throw new Error('Missing caregiver.');
  if (!llcId) throw new Error('An LLC is required — an adjustment with no LLC can never be paid out.');
  if (!DOLLAR_TYPES.includes(type)) throw new Error('Type must be Deduction, Reimbursement or Bonus.');
  if (!period?.period_start || !period?.period_end) throw new Error('Missing pay period.');

  const magnitude = Math.abs(Number(amount));
  if (!Number.isFinite(magnitude) || magnitude <= 0) throw new Error('Enter an amount greater than zero.');

  // Gas money is SSC paying the caregiver back. Filed as a deduction it takes
  // the fuel money OFF the check instead of adding it — the exact -$50 entry
  // this preset exists to prevent — so the write refuses it outright rather
  // than trusting the form to have got the direction right.
  if (reason === GAS_REASON && type !== 'reimbursement') {
    throw new Error(
      'Gas / Transportation is money SSC owes them, so it must be a Reimbursement. ' +
      'Choose Reimbursement, or pick a different reason.',
    );
  }

  if (reasonRequiresNote(reason) && !(note || '').trim()) {
    throw new Error(
      reason === GAS_REASON
        ? 'Say what the trip was and who approved it — that note is the record of the expense.'
        : 'A description is required.',
    );
  }

  const reasonText = reason === 'other' ? (note || '').trim() : reasonLabel(reason);
  if (!reasonText) throw new Error('A reason is required.');

  // Description is what shows on the payout line, so lead with the reason and
  // append the optional note only when it adds something.
  const extra = (note || '').trim();
  const description = reason === 'other' || !extra ? reasonText : `${reasonText} — ${extra}`;

  return base44.entities.StaffPayrollAdjustment.create({
    staff_id: staffId,
    llc_id: llcId,
    period_start: period.period_start,
    period_end: period.period_end,
    adjustment_type: type,
    amount: type === 'deduction' ? -magnitude : magnitude,
    description,
    approved_by: approvedBy || null,
  });
}

/**
 * Create an Extra Days Payout — the DAY path.
 *
 * The caller passes a day count; public.create_extra_days_payout resolves the
 * caregiver's rate the same way generate_disbursement_batch does, multiplies,
 * and inserts the row itself. No rate and no amount cross the wire in either
 * direction, which is the entire point: the seats that authorise these payouts
 * are barred from pay rates, and a returned amount divided by the days they
 * just typed IS the rate.
 *
 * Returns the RPC's own jsonb verdict rather than throwing, so the form can
 * render a specific server refusal ("No pay rate on file for …") inline instead
 * of a raw exception:
 *   { ok: true,  adjustment_id, staff, days, llc_id, already_batched,
 *                lands_on_period_end, message }
 *   { ok: false, error }
 *
 * `message` on success is not decoration — it names the period the payout will
 * land on, and warns when the LLC has already been paid for the chosen period.
 * Callers must show it, not toast it away.
 */
export async function createExtraDaysPayout({
  staffId, llcId, days, note, period, createdBy,
}) {
  if (!staffId) return { ok: false, error: 'Missing caregiver.' };
  if (!llcId) return { ok: false, error: 'An LLC is required — a payout with no LLC can never be paid out.' };
  if (!period?.period_start || !period?.period_end) return { ok: false, error: 'Missing pay period.' };

  const { data, error } = await supabase.rpc('create_extra_days_payout', {
    p_staff_id: staffId,
    p_llc_id: llcId,
    p_days: Number(days),
    p_note: (note || '').trim(),
    p_period_start: period.period_start,
    p_period_end: period.period_end,
    p_created_by: createdBy || null,
  });

  if (error) return { ok: false, error: error.message || 'Could not record the payout.' };
  if (!data || typeof data !== 'object') return { ok: false, error: 'Could not record the payout.' };
  return data;
}
