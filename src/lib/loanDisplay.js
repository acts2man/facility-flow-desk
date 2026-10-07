// Presentation logic for the Loans screens, kept out of the components so it is
// testable without a browser or a database.
//
// The load-bearing piece is loanDiscrepancies(). staff_loan carries two stored
// figures — installments_paid and balance_remaining — that NOTHING in the
// schema keeps in step with the installment ledger. They have been kept in step
// by hand, through several rounds of backfilling. Rather than pick a winner,
// every screen states the disagreement in the row where it appears and leaves
// the correction to a person.

import { formatMoney, moneyEquals, subtractMoney, sumMoney, toCents } from '@/lib/money';

export const LOAN_STATUS_LABELS = {
  active: 'Active',
  paused: 'Paused',
  paid: 'Paid off',
  written_off: 'Written off',
};

export const LOAN_STATUS_TONES = {
  active: 'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950 dark:text-blue-300',
  paused: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-300',
  paid: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300',
  written_off: 'bg-slate-200 text-slate-700 border-slate-400 dark:bg-slate-800 dark:text-slate-300',
};

export function loanStatusLabel(status) {
  return LOAN_STATUS_LABELS[status] || (status ? String(status).replace(/_/g, ' ') : '—');
}

export function loanStatusTone(status) {
  return LOAN_STATUS_TONES[status] || 'bg-muted text-muted-foreground border-border';
}

/** A loan is only deducted while it is active — this is the rule the SQL enforces. */
export function isDeducting(loan) {
  return loan?.status === 'active' && toCents(loan?.balance_remaining) > 0n;
}

/**
 * Everything about this loan that does not add up, in plain English.
 *
 * Each entry is { key, severity, title, detail }. `severity` is 'error' for a
 * disagreement between two stored facts (somebody has to decide which is right)
 * and 'warning' for something that is merely worth knowing.
 *
 * NOTHING here is inferred beyond the arithmetic it states. In particular it
 * never decides whether the counter or the ledger is correct.
 */
export function loanDiscrepancies(loan) {
  if (!loan) return [];
  const out = [];

  if (loan.counter_matches === false) {
    out.push({
      key: 'counter',
      severity: 'error',
      title: 'The installment counter and the installment ledger disagree',
      detail:
        `The advance says ${loan.installments_paid} installment`
        + `${Number(loan.installments_paid) === 1 ? '' : 's'} taken, but there `
        + `${loan.installment_rows === 1 ? 'is' : 'are'} ${loan.installment_rows} `
        + `installment row${loan.installment_rows === 1 ? '' : 's'} on record. `
        + 'Neither figure is assumed correct here — a payout run reads the balance, '
        + 'not the counter, so check which one matches the bank before changing either.',
    });
  }

  if (loan.balance_matches === false) {
    out.push({
      key: 'balance',
      severity: 'error',
      title: 'The stored balance does not match what has been repaid',
      detail:
        `${formatMoney(loan.original_principal)} advanced, less `
        + `${formatMoney(loan.installments_sum)} deducted from payouts`
        + (toCents(loan.cash_payments_sum) > 0n
          ? ` and ${formatMoney(loan.cash_payments_sum)} paid directly`
          : '')
        + (toCents(loan.written_off_amount) > 0n
          ? ` and ${formatMoney(loan.written_off_amount)} written off`
          : '')
        + `, comes to ${formatMoney(loan.expected_balance)} — but the advance stores `
        + `${formatMoney(loan.balance_remaining)}. The payout run will deduct against `
        + 'the stored figure.',
    });
  }

  if (!loan.llc_id) {
    out.push({
      key: 'no-lending-company',
      severity: 'error',
      title: 'No lending company recorded',
      detail:
        'The repayment will come off whichever company gave this worker the most '
        + 'days that period, which is not necessarily the company whose money went '
        + 'out. That is wrong per entity and wrong on the 1099. Set the lending '
        + 'company on the advance to fix it.',
    });
  }

  if (loan.status === 'paused') {
    out.push({
      key: 'paused',
      severity: 'warning',
      title: 'Deductions are paused',
      detail: loan.pause_reason
        ? `Paused: ${loan.pause_reason}`
        : 'No payout run will take an installment until this advance is resumed.',
    });
  }

  const shortfall = plannedShortfall(loan);
  if (shortfall) out.push(shortfall);

  return out;
}

/**
 * Does installment × count actually cover the principal? A plan that comes up
 * short is legal — the last installment is simply bigger — but it should be
 * visible before somebody promises a worker a schedule that does not add up.
 */
export function plannedShortfall(loan) {
  const inst = toCents(loan?.installment_amount);
  const count = Number(loan?.total_installments);
  const principal = toCents(loan?.original_principal);
  if (inst === null || principal === null || !Number.isFinite(count) || count < 1) return null;
  const planned = inst * BigInt(count);
  if (planned === principal) return null;
  const plannedStr = `${planned / 100n}.${String(planned % 100n).padStart(2, '0')}`;
  const over = planned > principal;
  return {
    key: 'plan',
    severity: 'warning',
    title: over ? 'The plan collects more than was advanced' : 'The plan does not cover the advance',
    detail:
      `${count} × ${formatMoney(loan.installment_amount)} = ${formatMoney(plannedStr)} against a `
      + `${formatMoney(loan.original_principal)} advance. `
      + (over
        ? 'The last deduction is capped at the balance still owed, so nothing extra is taken.'
        : 'The remaining balance carries on being deducted past the last planned installment.'),
  };
}

/** "Next deduction: $500.00 on the 09/11/26 pay date (08/22–09/04)." */
export function nextDeductionSentence(loan) {
  if (!loan) return null;
  if (loan.status === 'paused') return 'Paused — no deduction is scheduled.';
  if (loan.status === 'written_off') return 'Written off — nothing further is collected.';
  if (loan.status === 'paid') return 'Paid off.';
  if (!loan.next_period_start) {
    return 'No pay period is scheduled to deduct from yet.';
  }
  const pay = loan.next_pay_date ? ` on the ${shortDate(loan.next_pay_date)} pay date` : '';
  return `${formatMoney(loan.next_deduction)}${pay} `
    + `(${shortDate(loan.next_period_start)}–${shortDate(loan.next_period_end)})`;
}

/** MM/DD/YY from a YYYY-MM-DD string, without going near a JS Date. */
export function shortDate(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  return `${m[2]}/${m[3]}/${m[1].slice(2)}`;
}

/** MM/DD/YYYY from a YYYY-MM-DD string. */
export function longDate(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  return `${m[2]}/${m[3]}/${m[1]}`;
}

export const SCHEDULE_ROW_LABELS = {
  advance: 'Advanced',
  installment: 'Deducted from payout',
  cash_payment: 'Paid directly',
  legacy_deduction: 'Legacy record — not counted',
  write_off: 'Written off',
  scheduled: 'Scheduled',
};

export function scheduleRowLabel(kind) {
  return SCHEDULE_ROW_LABELS[kind] || kind || '—';
}

/**
 * Totals for the Payroll list header. Summed exactly, in cents — see money.js
 * for why this is not a chain of Number() calls.
 */
export function loanListTotals(rows) {
  const list = rows || [];
  return {
    count: list.length,
    outstanding: sumMoney(list.map((r) => r.balance_remaining)),
    advanced: sumMoney(list.map((r) => r.original_principal)),
    active: list.filter((r) => r.status === 'active').length,
    paused: list.filter((r) => r.status === 'paused').length,
    needsAttention: list.filter(
      (r) => r.balance_matches === false || r.counter_matches === false || !r.llc_id,
    ).length,
  };
}

/**
 * How much of the principal has been repaid, exactly. Used for the progress
 * line; the authoritative remaining figure is always balance_remaining, which
 * is what the payout engine reads.
 */
export function repaidToDate(loan) {
  if (!loan) return null;
  return subtractMoney(loan.original_principal, loan.balance_remaining);
}

/** True when the two stored figures and the ledger all agree. */
export function isReconciled(loan) {
  return loan?.balance_matches !== false && loan?.counter_matches !== false;
}

export { formatMoney, moneyEquals };
