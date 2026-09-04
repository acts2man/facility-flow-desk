// ============================================================================
// Payout run — the register-facing pure helpers.
//
// Everything here is a pure function over rows returned by
// get_payout_run_entries(). No Supabase, no React — so the rules that decide
// what an operator sees before they cut a payment are unit-testable on their
// own (src/lib/__tests__/payoutRun.test.js).
//
// ── SCOPE, AFTER THE #713 REBASE ────────────────────────────────────────────
// src/lib/payoutRunState.js already owns the run STATE MACHINE and the plain
// method/status vocabularies. This module deliberately does NOT restate any of
// that. What lives here is only what exists because marking a worker paid now
// writes the check register: the per-method reference rules, the mapping onto
// check_register.method, and the warnings that say a payment will not
// reconcile.
//
// The money itself is written by mark_disbursement_entry_paid() in Postgres,
// which is also where the method mapping and the memo are authored. The mirrors
// here exist ONLY to tell the operator what is about to be recorded; they never
// decide what gets written.
// ============================================================================

import { PAYMENT_METHODS } from '@/lib/payoutRunState';

// What each method calls its reference, and whether one is required.
//
// A LIVE CHECK always has a number, so that one is required — it is the whole
// point of the register row. Every other method may go in without one: an ACH
// trace or a Zelle confirmation is sometimes only available the next day, and
// cash often has no reference at all. A reference is NEVER validated as
// numeric.
export const METHOD_REFERENCE = {
  live_check:     { referenceLabel: 'Check number',              referenceRequired: true },
  direct_deposit: { referenceLabel: 'ACH trace / confirmation',  referenceRequired: false },
  zelle:          { referenceLabel: 'Confirmation number',       referenceRequired: false },
  cash:           { referenceLabel: 'Receipt reference',         referenceRequired: false },
  other:          { referenceLabel: 'Reference',                 referenceRequired: false },
};

/** The method's reference config. Unknown methods get the neutral default. */
export function methodConfig(value) {
  return METHOD_REFERENCE[value] || { referenceLabel: 'Reference', referenceRequired: false };
}

/** True when this method cannot be recorded without a reference. */
export function referenceRequiredFor(method) {
  return methodConfig(method).referenceRequired;
}

// How each payout method is stored on check_register.method. Mirrors
// payout_register_method() in the migration, one for one — the register says
// 'ach' where the payout run says 'direct_deposit'.
export const REGISTER_METHOD = {
  live_check: 'live_check',
  direct_deposit: 'ach',
  zelle: 'zelle',
  cash: 'cash',
  other: 'other',
};

// The exact sentence the run shows for a worker with no vendor row. The payment
// is still recorded — it is never skipped and no vendor is invented — but
// nothing will match it during reconciliation, and that has to be visible at
// the moment the payment is made rather than discovered in January.
export const NO_VENDOR_WARNING = 'no vendor record — reconciliation will not match this one';

/**
 * Everything wrong with a row that the operator should see BEFORE they mark it
 * paid. Deliberately warnings, not blocks: a payout that cannot reconcile is
 * still a payout that happened, and refusing to record it would put the CRM
 * further from the truth, not closer.
 *
 * The one exception is a missing paying LLC, which Postgres refuses outright —
 * check_register.llc_id is NOT NULL and the LLC is what makes the payment
 * attributable to a 1099 issuer.
 */
export function entryWarnings(row) {
  const out = [];
  if (!row) return out;
  if (!row.vendor_id) out.push(NO_VENDOR_WARNING);
  if (!row.bank_account_id) {
    out.push(`no bank account resolved for ${row.llc_name || row.llc_id || 'this LLC'} — reconciliation will not match this one`);
  }
  if (!row.llc_id) out.push('no paying LLC — this payout cannot be recorded until one is set');
  if (Number(row.net_disbursement) <= 0) out.push('net payout is zero — there is nothing to pay');
  return out;
}

/**
 * True when the row can be marked paid at all.
 *
 * `payment_status` is #713's vocabulary — pending | sent | cleared | returned |
 * voided — and is NULL on every entry that predates it. NULL and 'pending' both
 * mean "never paid"; anything else has already been actioned and must be voided
 * or reissued rather than re-marked. Mirrors the guard in
 * mark_disbursement_entry_paid().
 */
export function canMarkPaid(row) {
  if (!row) return false;
  const status = row.payment_status || 'pending';
  return status === 'pending' && !!row.llc_id && Number(row.net_disbursement) > 0;
}

/** A voided payout is not a payout — it is excluded from the run's totals. */
export function isVoided(row) {
  return row?.payment_status === 'voided';
}

/** Only a payout that actually went out can be voided or reissued. */
export function canVoid(row) {
  if (!row) return false;
  const status = row.payment_status || 'pending';
  return status !== 'pending' && status !== 'voided';
}

/**
 * Client-side mirror of the two hard rules in mark_disbursement_entry_paid():
 * a method is required, and a LIVE CHECK needs its number.
 */
export function validateMarkPaid({ method, reference } = {}) {
  if (!method) return 'Choose how this payout was made.';
  if (!PAYMENT_METHODS.some((m) => m.value === method)) return 'Unknown payment method.';
  if (referenceRequiredFor(method) && !String(reference || '').trim()) {
    return 'A live check needs its check number.';
  }
  return null;
}

// ── WHAT THE DRAFT LEFT OUT ─────────────────────────────────────────────────
// A payout run is built from APPROVED timecards only. The preview it was
// drafted from counts scheduled days too, so a worker routinely lands on the
// run with fewer days than the screen behind it showed: Marie Ann Taylor went
// 14 → 12, Merewalesi Qalikalsi 4 → 1.
//
// Dropping those days is correct — nobody is paid for a day with no signed
// timesheet. Dropping them SILENTLY is not. An operator looking at 1 day for
// someone who worked 4 has no way to tell whether the schedule was wrong, the
// rate was wrong, or three timecards are sitting unapproved.
//
// Both helpers below read open_days / open_dates STRAIGHT off
// get_period_payout_preview. Neither recomputes what is open — that rule lives
// in Postgres, is shared with get_outstanding_payouts, and a second copy of it
// here is how two screens start disagreeing about the same worker.

/**
 * Per (worker, home) rows are collapsed to the worker, because the preview is
 * one row per (worker, paying LLC) and a run can carry two homes for one
 * company.
 *
 * @param {Array} entries      rows from get_payout_run_entries()
 * @returns {Map<string, {days:number, monthly:boolean, rows:Array}>}
 */
function groupEntriesByStaff(entries) {
  const byStaff = new Map();
  for (const e of entries || []) {
    if (!e?.staff_id) continue;
    const g = byStaff.get(e.staff_id) || { days: 0, monthly: false, rows: [] };
    // A monthly-rate line has no day count behind it at all (days_worked is
    // NULL), so comparing it against the preview's day count would invent a
    // shortfall for somebody who is not paid by the day.
    if (e.pay_basis === 'monthly') g.monthly = true;
    g.days += Number(e.days_worked) || 0;
    g.rows.push(e);
    byStaff.set(e.staff_id, g);
  }
  return byStaff;
}

/** The row that carries a worker's chip: most days, ties broken by entry id. */
function anchorRow(rows) {
  return [...rows].sort(
    (a, b) => (Number(b.days_worked) || 0) - (Number(a.days_worked) || 0)
      || String(a.entry_id).localeCompare(String(b.entry_id)),
  )[0];
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * How many days the run is paying for that the preview counted, per worker.
 *
 * @param {Array} entries      rows from get_payout_run_entries()
 * @param {Array} previewRows  rows from get_period_payout_preview(), ALREADY
 *                             filtered to this run's paying LLC
 * @returns {{
 *   byEntry: Record<string, {missing:number, dates:string[], previewDays:number, runDays:number, worker:string}>,
 *   absentWorkers: Array<{staffId:string, worker:string, missing:number, dates:string[]}>,
 *   totalMissing: number
 * }}
 *
 * `absentWorkers` is the extreme case and is reported separately: somebody the
 * preview shows with days who has NO line on the run at all, because not one of
 * their days was approved. There is no row to hang a chip on, and saying
 * nothing about them would be the same defect, worse.
 */
export function runDayShortfall(entries = [], previewRows = []) {
  const byStaff = groupEntriesByStaff(entries);
  const byEntry = {};
  const absentWorkers = [];
  let totalMissing = 0;

  for (const p of previewRows || []) {
    const g = byStaff.get(p?.out_staff_id);
    if (g?.monthly) continue;

    const previewDays = Number(p?.days) || 0;
    const runDays = g ? g.days : 0;
    const missing = round2(previewDays - runDays);
    if (missing <= 0) continue;

    totalMissing = round2(totalMissing + missing);
    const dates = Array.isArray(p?.open_dates) ? p.open_dates : [];

    if (!g) {
      absentWorkers.push({ staffId: p.out_staff_id, worker: p.worker, missing, dates });
      continue;
    }
    byEntry[anchorRow(g.rows).entry_id] = {
      missing, dates, previewDays, runDays, worker: p.worker,
    };
  }

  return { byEntry, absentWorkers, totalMissing };
}

/**
 * Which rows belong to a worker who still has OPEN days for this period — a
 * scheduled day at this company that has already passed with no approved or
 * paid timecard behind it.
 *
 * Every row of that worker is flagged, not just the anchor: the rule is about
 * the person, and a bulk tick on their second home would pay them just as
 * wrongly as one on their first.
 *
 * @returns {Record<string, {n:number, dates:string[]}>} keyed by entry_id
 */
export function openDaysByEntry(entries = [], previewRows = []) {
  const byStaff = new Map();
  for (const p of previewRows || []) {
    const n = Number(p?.open_days) || 0;
    if (n > 0 && p?.out_staff_id) {
      byStaff.set(p.out_staff_id, { n, dates: Array.isArray(p.open_dates) ? p.open_dates : [] });
    }
  }
  const out = {};
  for (const e of entries || []) {
    const hit = e?.staff_id ? byStaff.get(e.staff_id) : null;
    if (hit) out[e.entry_id] = hit;
  }
  return out;
}

/**
 * THE HOUSE RULE, the one /payments already enforces on its Outstanding tab:
 * nobody is payable until every scheduled day of theirs at that company in that
 * period is settled.
 *
 * On a payout run it gates the BULK tick only. The row keeps its own Record
 * payment button, behind a confirm step that names the open dates — sometimes a
 * worker genuinely has to be paid before a timesheet lands, and that is a
 * decision somebody makes one person at a time, not something twelve
 * checkboxes do at once.
 */
export function isBulkSelectable(entry, open) {
  return canMarkPaid(entry) && !(Number(open?.n) > 0);
}
