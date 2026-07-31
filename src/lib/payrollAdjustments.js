// ============================================================================
// Payroll adjustments — data layer for the "Adjustment" action on Timecard
// Approval and Timesheets.
//
// An adjustment is a flat dollar amount added to (bonus) or recovered from
// (deduction) a caregiver's NET payout for a pay period. It never changes what
// they EARNED: generate_disbursement_batch keeps gross_disbursement at
// rate x days and writes the adjusted figure to net_disbursement. Gross is the
// 1099 number; net is what the check is written for.
//
// TWO THINGS THIS MODULE DELIBERATELY DOES NOT DO:
//
//   • taxable_1099 is NEVER sent. It is derived in the database from
//     adjustment_type by trg_spa_derive_taxable_1099 (addition -> true,
//     deduction/reimbursement -> false). Sending it would be ignored anyway;
//     not sending it is the honest expression of "this is not a human choice".
//
//   • Double shift is not here. It is timecard.pay_days — a RATE MULTIPLIER,
//     not a flat amount — and it belongs to the timecard, not to this ledger.
//
// LLC IS REQUIRED AND MUST BE ONE THE CAREGIVER ACTUALLY WORKS. An adjustment
// is matched to a batch by (staff_id, llc_id); one pinned to an LLC they never
// work can never be taken, and would sit outstanding forever. See
// llcOptionsForStaff below.
// ============================================================================

import { supabase } from '@/lib/supabaseClient';

/** Bonus adds to the payout; Deduction recovers money SSC already advanced. */
export const ADJUSTMENT_TYPES = [
  { value: 'addition', label: 'Bonus', sign: 1 },
  { value: 'deduction', label: 'Deduction', sign: -1 },
];

/**
 * Reason dropdown. `code` is stored in reason_code; `label` opens the
 * human-readable description. "other" requires free text — see validateDraft.
 */
export const ADJUSTMENT_REASONS = [
  { code: 'lyft_uber', label: 'Lyft/Uber ride' },
  { code: 'tb_test', label: 'TB test fee' },
  { code: 'health_screening', label: 'Health screening fee' },
  { code: 'cpr_training', label: 'CPR training fee' },
  { code: 'equipment', label: 'Equipment' },
  { code: 'overpayment_recovery', label: 'Overpayment recovery' },
  { code: 'bonus', label: 'Bonus' },
  { code: 'other', label: 'Other' },
];

export const reasonLabel = (code) =>
  ADJUSTMENT_REASONS.find((r) => r.code === code)?.label || code || '';

/** Money for display. Negative renders with the minus, never in parentheses. */
export const fmtAmount = (n) => {
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${v < 0 ? '-' : ''}$${s}`;
};

/**
 * The LLCs this caregiver is actually scheduled at in the current or next pay
 * period — the only LLCs an adjustment can realistically be taken from.
 *
 * Reads schedule_assignment (not timecard) on purpose: an adjustment is usually
 * raised BEFORE the work is submitted, so the schedule is what is known.
 *
 * @param {string} staffId
 * @param {string} fromISO inclusive YYYY-MM-DD (current period start)
 * @param {string} toISO   inclusive YYYY-MM-DD (next period end)
 * @returns {Promise<Array<{llc_id: string, days: number}>>} most days first
 */
export async function llcOptionsForStaff(staffId, fromISO, toISO) {
  if (!staffId || !fromISO || !toISO) return [];
  const { data, error } = await supabase
    .from('schedule_assignment')
    .select('service_date, facility:facility_id (llc_id)')
    .eq('staff_id', staffId)
    .gte('service_date', fromISO)
    .lte('service_date', toISO);
  if (error) throw error;

  const byLlc = new Map();
  (data || []).forEach((row) => {
    const llc = row?.facility?.llc_id;
    if (!llc) return;
    byLlc.set(llc, (byLlc.get(llc) || 0) + 1);
  });
  return [...byLlc.entries()]
    .map(([llc_id, days]) => ({ llc_id, days }))
    .sort((a, b) => b.days - a.days || a.llc_id.localeCompare(b.llc_id));
}

/**
 * This caregiver's OUTSTANDING adjustments — everything not yet taken by a
 * batch, from any period. Shown in the dialog so nobody raises a duplicate of
 * something that is already queued (the exact failure that produced two of the
 * rows currently on file).
 *
 * Not filtered by period: an unapplied adjustment rolls forward until it is
 * taken, so a row from a closed period is still outstanding and still relevant.
 */
export async function listOutstandingAdjustments(staffId) {
  if (!staffId) return [];
  const { data, error } = await supabase
    .from('staff_payroll_adjustment')
    .select('id, period_start, period_end, adjustment_type, amount, description, llc_id, approved_by, created_at, reason_code')
    .eq('staff_id', staffId)
    .eq('applied', false)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

/**
 * Validate a dialog draft. Returns a field->message map; empty means valid.
 * Kept pure and exported so it can be unit-tested without a Supabase client.
 */
export function validateDraft(draft) {
  const errors = {};
  const { adjustmentType, amount, llcId, reasonCode, reasonOther } = draft || {};

  if (!adjustmentType) errors.adjustmentType = 'Choose Bonus or Deduction.';

  const n = Number(amount);
  if (amount === '' || amount === null || amount === undefined) {
    errors.amount = 'Enter an amount.';
  } else if (!Number.isFinite(n)) {
    errors.amount = 'Enter a number.';
  } else if (n <= 0) {
    // Always entered positive. The sign comes from the type, so a typed minus
    // on a Deduction would otherwise silently become a bonus.
    errors.amount = 'Enter a positive amount — Deduction already subtracts.';
  } else if (Math.round(n * 100) / 100 !== n) {
    errors.amount = 'Use at most two decimal places.';
  }

  if (!llcId) errors.llcId = 'Choose the LLC this comes out of.';
  if (!reasonCode) errors.reasonCode = 'Choose a reason.';
  if (reasonCode === 'other' && !String(reasonOther || '').trim()) {
    errors.reasonOther = 'Describe the reason.';
  }
  return errors;
}

/**
 * Signed amount for storage: deductions negative, bonuses positive. The dialog
 * always collects a positive number.
 */
export function signedAmount(adjustmentType, amount) {
  const n = Math.abs(Number(amount) || 0);
  return adjustmentType === 'deduction' ? -n : n;
}

/** The description sentence stored on the row: reason, then the optional note. */
export function composeDescription({ reasonCode, reasonOther, note }) {
  const head = reasonCode === 'other'
    ? String(reasonOther || '').trim()
    : reasonLabel(reasonCode);
  const tail = String(note || '').trim();
  return tail ? `${head} — ${tail}` : head;
}

/**
 * Create one adjustment.
 *
 * `approved_by` records WHO raised it (name, falling back to email) — the
 * column already carries that meaning on every row on file.
 *
 * taxable_1099 is intentionally absent from the payload; the database derives
 * it. See the module header.
 */
export async function createAdjustment({
  staffId, periodStart, periodEnd, adjustmentType, amount,
  llcId, reasonCode, reasonOther, note, actor,
}) {
  const errors = validateDraft({ adjustmentType, amount, llcId, reasonCode, reasonOther });
  if (Object.keys(errors).length) {
    const e = new Error('This adjustment is not complete.');
    e.fieldErrors = errors;
    throw e;
  }
  const row = {
    staff_id: staffId,
    period_start: periodStart,
    period_end: periodEnd,
    adjustment_type: adjustmentType,
    amount: signedAmount(adjustmentType, amount),
    description: composeDescription({ reasonCode, reasonOther, note }),
    reason_code: reasonCode,
    llc_id: llcId,
    approved_by: actor || null,
    applied: false,
  };
  const { data, error } = await supabase
    .from('staff_payroll_adjustment')
    .insert(row)
    .select('id, amount, adjustment_type, taxable_1099, llc_id')
    .single();
  if (error) throw error;
  return data;
}
