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
// SERVICE DATE, AND THE THREE-PERIOD WRITE WINDOW
//   staff_payroll_adjustment.service_date says WHICH DAY an adjustment is for —
//   the day of the Lyft ride, the shift a bonus recognises, the extra day being
//   paid. It is OPTIONAL: 30 rows predate the column and inventing a date for
//   them would be a lie, so a null date behaves exactly as it always did. When
//   one IS given it must fall inside the pay period, which serviceDateError()
//   enforces here and a CHECK constraint enforces in Postgres.
//
//   Payout lands the FRIDAY AFTER a period ends, so the office needs to write to
//   LAST, CURRENT and NEXT at once. getAdjustmentPeriods() reads those three
//   from get_adjustment_period_window(), which derives "current" from
//   current_open_pay_period() — the definition the timesheet-link trigger and
//   check_missing_timesheet_links() already share. This module deliberately no
//   longer picks the current period itself; a second definition of "current" is
//   how two screens start disagreeing about which fortnight it is.
//
//   Anything OLDER than last is still writable — a late receipt is exactly the
//   case — but only with a REASON, because backdating into a settled period is
//   a decision, not a default. requiresBackdateReason() draws that line and
//   BACKDATE_REASONS names the ones that come up.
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

import { listAll, filterAll } from "@/lib/paginatedFetch";
import { base44 } from '@/api/base44Client';
import { supabase } from '@/lib/supabaseClient';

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

// ── The three-period write window ───────────────────────────────────────────

/**
 * The reasons an adjustment may be backdated past the three-period window.
 *
 * Free text is only reachable through "Other", so the cases that recur stay
 * countable. Every one of these is a real thing that happens: the receipt turns
 * up a fortnight late, the bonus was agreed verbally and never filed, the last
 * payout was short and somebody has to make it right.
 */
export const BACKDATE_REASONS = [
  { value: 'late_receipt',     label: 'Receipt or invoice arrived late' },
  { value: 'missed_entry',     label: 'Missed when the period was open' },
  { value: 'payout_correction', label: 'Correcting a payout already made' },
  { value: 'agreed_verbally',  label: 'Agreed at the time, filed now' },
  { value: 'other',            label: 'Other' },
];

export function backdateReasonLabel(value) {
  return BACKDATE_REASONS.find(r => r.value === value)?.label || value || '';
}

/** A backdating reason that means nothing without a description. */
export function backdateReasonRequiresNote(value) {
  return value === 'other';
}

/**
 * The three periods the office may write to without explaining itself:
 * LAST, CURRENT and NEXT.
 *
 * Read from get_adjustment_period_window(), which derives "current" from
 * current_open_pay_period() and READS last/next out of pay_period. Nothing here
 * computes a period by adding 14 days to a date: the anchor lives in
 * pay_cycle_setting, and a window that does not exist as a row is a window no
 * batch will ever run for.
 *
 * `all` is still the full pay_period list, because the "older period" path needs
 * something to choose from.
 *
 * Returns { last, current, next, all }. current is null when there is no open
 * pay period containing today — a real condition the office has to fix, and one
 * the form says out loud rather than papering over with a guess.
 */
export async function getAdjustmentPeriods() {
  const [{ data: win, error }, all] = await Promise.all([
    supabase.rpc('get_adjustment_period_window'),
    base44.entities.PayPeriod.list('period_start', 500),
  ]);
  if (error) throw error;

  const bySlot = {};
  (win || []).forEach((w) => { bySlot[w.slot] = w; });
  return {
    last: bySlot.last || null,
    current: bySlot.current || null,
    next: bySlot.next || null,
    all: all || [],
  };
}

/**
 * True when `period` falls OUTSIDE the three-period window — older than "last".
 *
 * Last, current and next are all ordinary writes: payout lands the Friday after
 * a period ends, so all three are live at once and none of them needs
 * explaining. Reaching further back does: a receipt from three weeks ago is a
 * legitimate thing to file and also a decision somebody should have to name.
 */
export function requiresBackdateReason(period, { last, current } = {}) {
  const floor = last?.period_start || current?.period_start;
  if (!period || !floor) return false;
  return String(period.period_start) < String(floor);
}

/**
 * What will actually happen to money filed against `period`. Pure, because the
 * sentence the form shows has to be the same rule the preview implements.
 *
 *   'prestaged'      a future period — deliberately held back until then.
 *   'normal'         the current period — joins the payout being drafted now.
 *   'joins_open_run' an earlier period whose payout has not been built yet, so
 *                    it still rides on that period's own run.
 *   'supplemental'   an earlier period whose payout has already been built. No
 *                    run will carry it: it surfaces as its own line on the
 *                    CURRENT payout preview and is paid as its own transaction,
 *                    which is what keeps the 1099 year and the paying company
 *                    right.
 */
export function payoutOutlook(period, { last, current } = {}) {
  if (!period || !current) return null;
  const ps = String(period.period_start);
  const cs = String(current.period_start);
  if (ps > cs) return 'prestaged';
  if (ps === cs) return 'normal';
  // Older than the window: treated as settled. runs_started is only known for
  // the three window slots, and claiming "this will join that period's payout"
  // about a fortnight from July would be a promise nothing keeps.
  if (requiresBackdateReason(period, { last, current })) return 'supplemental';
  return (Number(period.runs_started) || 0) > 0 ? 'supplemental' : 'joins_open_run';
}

/**
 * Why a service_date cannot be saved against this period, or null when it can.
 *
 * A blank date is always fine — service_date is nullable on purpose. A date
 * outside the period is refused here so the user reads a sentence instead of a
 * constraint name; Postgres refuses the same row through
 * staff_payroll_adjustment_service_date_in_period, so a bypassed form cannot
 * write one either.
 */
export function serviceDateError(serviceDate, period) {
  const d = String(serviceDate || '').trim();
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'Enter the day as a date.';
  if (!period?.period_start || !period?.period_end) return 'Pick a pay period first.';
  if (d < String(period.period_start) || d > String(period.period_end)) {
    return `That day is outside the pay period ${fmtShort(period.period_start)} – ${fmtShort(period.period_end)}. `
      + 'Pick a day inside the period, or change the period.';
  }
  return null;
}

/** "9/8" — the compact form used inside validation sentences. */
function fmtShort(iso) {
  const [, m, d] = String(iso || '').split('-');
  return m ? `${Number(m)}/${Number(d)}` : String(iso || '');
}

/**
 * "Sep 8" — how a service_date is printed next to an adjustment. Built from the
 * date string directly, never through a Date in the browser's zone: a
 * YYYY-MM-DD parsed as UTC and rendered locally slides to the day before.
 */
export function serviceDateLabel(iso) {
  if (!iso) return '';
  const [Y, M, D] = String(iso).split('-').map(Number);
  if (!Y || !M || !D) return String(iso);
  return new Date(Date.UTC(Y, M - 1, D, 12))
    .toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
}

/**
 * llc_id -> display name, from the same LlcSender list getWorkedLlcOptions uses,
 * so the two never disagree. A code with no sender row falls back to the code —
 * an unresolved key beats an empty cell, and it is the only case where a bare
 * code is acceptable.
 */
export async function getLlcLabelMap() {
  const senders = await base44.entities.LlcSender.list('llc_id', 500) || [];
  const map = {};
  senders.forEach((l) => { if (l.llc_id && l.display_name) map[l.llc_id] = l.display_name; });
  return map;
}

/**
 * The date span the LLC picker should look at, given the write window and the
 * period actually selected.
 *
 * The window alone is not enough once the office backdates: an adjustment filed
 * against July has to offer the companies they worked in JULY, and those may not
 * be the ones they work now. So the span stretches to cover both. Pure, so the
 * rule is testable without a database.
 */
export function llcLookupRange({ last, current, next, selected } = {}) {
  const starts = [last, current, selected].filter(Boolean).map(p => String(p.period_start));
  const ends = [next, current, selected].filter(Boolean).map(p => String(p.period_end));
  if (!starts.length || !ends.length) return null;
  return { from: starts.sort()[0], to: ends.sort()[ends.length - 1] };
}

/**
 * LLCs this caregiver actually works, over a date span.
 *
 * Sources are UNIONed on purpose:
 *   • schedule_assignment — what they are rostered for (covers a future period,
 *     which has no timecards yet).
 *   • timecard            — what they actually worked (covers someone who picked
 *     up a shift that was never put on the schedule; excluding their LLC would
 *     block a legitimate adjustment).
 *
 * Returns [{ llcId, llcName, days, source }] sorted by most days first, so the
 * LLC they work most is the natural default.
 */
export async function getWorkedLlcOptions(staffId, range = {}) {
  const from = range.from;
  const to = range.to;
  if (!staffId || !from || !to) return [];

  const [assignments, timecards, facilities, llcSenders] = await Promise.all([
    filterAll("ScheduleAssignment", { staff_id: staffId, service_date: { $gte: from, $lte: to } }, 'service_date'),
    filterAll("Timecard", { staff_id: staffId, work_date: { $gte: from, $lte: to } }, 'work_date'),
    listAll("Facility", 'display_name'),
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
export async function getOutstandingAdjustments(staffId, { floorView = false } = {}) {
  if (!staffId) return [];
  if (floorView) {
    // A seat that cannot see pay rates (home_director / compliance_manager) reads the
    // limited view: Extra Days rows are listed, with amount and description NULL, so the
    // duplicate guard still works without exposing a daily rate or the typed note. The
    // table itself only returns that seat's dollar rows (migration 20261124033500).
    const { data, error } = await supabase
      .from('staff_payroll_adjustment_floor')
      .select('*')
      .eq('staff_id', staffId)
      .eq('applied', false)
      .order('created_at', { ascending: false })
      .limit(200);
    if (!error) return data || [];
    // Deploy window only: the frontend can ship before the migration. The table read below
    // is what this seat always had, so the dialog still opens (it just lacks Extra Days rows).
    if (!/does not exist|could not find the table|schema cache/i.test(`${error.message || ''} ${error.details || ''}`)
        && !['PGRST205', 'PGRST202', '42P01'].includes(String(error.code))) {
      throw error;
    }
  }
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
  serviceDate, backdated, backdateReason, backdateNote,
}) {
  if (!staffId) throw new Error('Missing caregiver.');
  if (!llcId) throw new Error('An LLC is required — an adjustment with no LLC can never be paid out.');
  if (!DOLLAR_TYPES.includes(type)) throw new Error('Type must be Deduction, Reimbursement or Bonus.');
  if (!period?.period_start || !period?.period_end) throw new Error('Missing pay period.');

  // A date outside its period is refused here as well as by the CHECK
  // constraint, so a caller that skips the form still cannot write one.
  const dateProblem = serviceDateError(serviceDate, period);
  if (dateProblem) throw new Error(dateProblem);

  // Backdating past the three-period window is a decision. It is recorded on
  // the description, because that is the text every downstream screen and the
  // payout line already show — a reason nobody ever reads is not a control.
  if (backdated) {
    if (!backdateReason) {
      throw new Error('Say why this is being filed against a period that has already closed.');
    }
    if (backdateReasonRequiresNote(backdateReason) && !(backdateNote || '').trim()) {
      throw new Error('"Other" needs a description of why this is being backdated.');
    }
  }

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
  let description = reason === 'other' || !extra ? reasonText : `${reasonText} — ${extra}`;
  if (backdated) {
    const why = backdateReason === 'other'
      ? (backdateNote || '').trim()
      : backdateReasonLabel(backdateReason);
    description += ` [Backdated to ${period.period_start}–${period.period_end}: ${why}]`;
  }

  return base44.entities.StaffPayrollAdjustment.create({
    staff_id: staffId,
    llc_id: llcId,
    period_start: period.period_start,
    period_end: period.period_end,
    adjustment_type: type,
    amount: type === 'deduction' ? -magnitude : magnitude,
    description,
    approved_by: approvedBy || null,
    // Nullable on purpose — an adjustment nobody could date is still valid, and
    // guessing one would be inventing a fact about somebody's pay.
    service_date: String(serviceDate || '').trim() || null,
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
  staffId, llcId, days, note, period, createdBy, serviceDate,
  backdated, backdateReason, backdateNote,
}) {
  if (!staffId) return { ok: false, error: 'Missing caregiver.' };
  if (!llcId) return { ok: false, error: 'An LLC is required — a payout with no LLC can never be paid out.' };
  if (!period?.period_start || !period?.period_end) return { ok: false, error: 'Missing pay period.' };

  const dateProblem = serviceDateError(serviceDate, period);
  if (dateProblem) return { ok: false, error: dateProblem };

  if (backdated) {
    if (!backdateReason) {
      return { ok: false, error: 'Say why this is being filed against a period that has already closed.' };
    }
    if (backdateReasonRequiresNote(backdateReason) && !(backdateNote || '').trim()) {
      return { ok: false, error: '"Other" needs a description of why this is being backdated.' };
    }
  }

  // The RPC composes the description from the day count plus the note, so the
  // backdating reason rides along on the note rather than in a field of its own.
  const why = backdated
    ? ` [Backdated to ${period.period_start}–${period.period_end}: `
      + `${backdateReason === 'other' ? (backdateNote || '').trim() : backdateReasonLabel(backdateReason)}]`
    : '';

  const { data, error } = await supabase.rpc('create_extra_days_payout', {
    p_staff_id: staffId,
    p_llc_id: llcId,
    p_days: Number(days),
    p_note: (note || '').trim() + why,
    p_period_start: period.period_start,
    p_period_end: period.period_end,
    p_created_by: createdBy || null,
    p_service_date: String(serviceDate || '').trim() || null,
  });

  if (error) return { ok: false, error: error.message || 'Could not record the payout.' };
  if (!data || typeof data !== 'object') return { ok: false, error: 'Could not record the payout.' };
  return data;
}
