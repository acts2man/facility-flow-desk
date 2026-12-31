// Labor (payout) checks logged from Check Register.
//
// A check paid to a worker (their payee record is linked to a staff profile)
// is a caregiver payout. It is saved through record_labor_check(), which
// codes it to 320 Contract Labor, records the payout for exactly the days,
// adjustments and advance installment the checks-to-cut list used, and so
// reaches the worker's 1099. The database refuses an amount that is not the
// list's amount; this screen never shows a rate, a day count or a gross.
//
// Pure rules only (no client import), so they can be tested.

export const CONTRACT_LABOR_CODE = "320";

export function isContractLaborCategory(category) {
  return !!category && String(category.code ?? "").trim() === CONTRACT_LABOR_CODE;
}

/**
 * Returns an error sentence when a check coded (on any line) to 320 Contract
 * Labor is paid to a payee that is not a worker. null when fine.
 */
export function contractLaborPayeeError({ allocations, gridCategories, vendor, isRefund }) {
  if (isRefund) return null;
  const byId = new Map((gridCategories || []).map(c => [c.id, c]));
  const codedToLabor = (allocations || []).some(a => isContractLaborCategory(byId.get(a.expense_category_id)));
  if (!codedToLabor) return null;
  if (vendor?.staff_id) return null;
  return "Contract Labor checks must be paid to a worker. Pick the worker as the payee (their payee record must be linked to their staff profile).";
}

/** "12/12/26-12/25/26", the same text as the check memo. */
export function formatPayPeriod(p) {
  if (!p?.period_start || !p?.period_end) return "";
  const f = (d) => { const [y, m, dd] = String(d).slice(0, 10).split("-"); return `${m}/${dd}/${y.slice(2)}`; };
  return `${f(p.period_start)}-${f(p.period_end)}`;
}

export function periodKey(p) {
  return p ? `${p.period_start}|${p.period_end}` : "";
}

/** The keys a labor-check answer may carry. Anything else is never shown. */
export const LABOR_CHECK_RESULT_KEYS = [
  "ok", "error", "dry_run", "action", "worker", "llc_id", "llc_name",
  "check_number", "amount", "memo", "check_register_id", "payment_id",
];

/** Keeps only the allowed keys (a rate or day count can never reach the screen). */
export function safeLaborCheckResult(r) {
  const out = {};
  if (!r || typeof r !== "object") return out;
  for (const k of LABOR_CHECK_RESULT_KEYS) if (k in r) out[k] = r[k];
  return out;
}
