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
// ============================================================================

import { base44 } from '@/api/base44Client';
import { todayLA } from '@/lib/dateLA';
import { pickDefaultPeriod } from '@/lib/timesheetsData';

// The reason list. Free text is only reachable through "Other", so the common
// cases stay consistent enough to report on later.
// `type` pre-selects Bonus vs Deduction; null means "either, ask the user".
export const ADJUSTMENT_REASONS = [
  { value: 'lyft_uber_ride',     label: 'Lyft/Uber ride',      type: 'deduction' },
  { value: 'tb_test_fee',        label: 'TB test fee',         type: 'deduction' },
  { value: 'health_screening',   label: 'Health screening fee', type: 'deduction' },
  { value: 'cpr_training_fee',   label: 'CPR training fee',    type: 'deduction' },
  { value: 'equipment',          label: 'Equipment',           type: 'deduction' },
  { value: 'overpayment_recovery', label: 'Overpayment recovery', type: 'deduction' },
  { value: 'bonus',              label: 'Bonus',               type: 'addition'  },
  { value: 'other',              label: 'Other',               type: null        },
];

export function reasonLabel(value) {
  return ADJUSTMENT_REASONS.find(r => r.value === value)?.label || value || '';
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

/**
 * Create one adjustment.
 *
 * `amount` arrives as a POSITIVE number from the form; deductions are stored
 * NEGATIVE, matching every row already on file (-26.96, -350.00, ...) and the
 * calc, which simply sums amounts onto gross.
 *
 * taxable_1099 is NOT sent. The database derives it from adjustment_type.
 */
export async function createAdjustment({
  staffId, llcId, type, amount, reason, note, period, approvedBy,
}) {
  if (!staffId) throw new Error('Missing caregiver.');
  if (!llcId) throw new Error('An LLC is required — an adjustment with no LLC can never be paid out.');
  if (type !== 'addition' && type !== 'deduction') throw new Error('Type must be Bonus or Deduction.');
  if (!period?.period_start || !period?.period_end) throw new Error('Missing pay period.');

  const magnitude = Math.abs(Number(amount));
  if (!Number.isFinite(magnitude) || magnitude <= 0) throw new Error('Enter an amount greater than zero.');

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
