// Refund of a resident's cash on account (TKT-01057). Pure helpers; the database call lives in cashRefundApi.js.
// The rules themselves (pool, oldest-first order, the cap, the check row, the void restore) are enforced by
// public.refund_cash_on_account() and its void trigger; these helpers only shape what the screen shows.

export const REFUND_METHODS = [
  { value: "live_check", label: "Live check" },
  { value: "ach", label: "ACH" },
  { value: "zelle", label: "Zelle" },
];

// Held cash grouped by paying company. A held row with no company is usable by any company's refund, exactly as
// in apply_held_cash_to_invoice(); it is counted in every company's total.
export function heldCashByLlc(heldPayments = []) {
  const live = (heldPayments || []).filter(
    (p) => p && !p.invoice_id && !p.is_soft_deleted && p.status !== "reversed" && (p.payment_kind || "care") === "care"
  );
  const unassigned = live.filter((p) => !p.llc_id).reduce((s, p) => s + Math.abs(Number(p.amount) || 0), 0);
  const byLlc = new Map();
  for (const p of live) {
    if (!p.llc_id) continue;
    byLlc.set(p.llc_id, (byLlc.get(p.llc_id) || 0) + Math.abs(Number(p.amount) || 0));
  }
  const out = [...byLlc.entries()].map(([llc_id, amount]) => ({ llc_id, amount: round2(amount + unassigned) }));
  return out.sort((a, b) => b.amount - a.amount);
}

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// Screen-side check before the dry run; the database repeats every rule.
export function refundFormError({ amount, maxAmount, llcId, bankAccountId, checkNumber, method }) {
  const n = Number(amount);
  if (!llcId) return "Choose the company paying the refund.";
  if (!Number.isFinite(n) || n <= 0) return "Enter a refund amount above $0.00.";
  if (round2(n) !== n) return "Use at most two decimals.";
  if (n > round2(maxAmount)) return `That is more than the $${round2(maxAmount).toFixed(2)} on account.`;
  if (!bankAccountId) return "Choose the bank account the refund is paid from.";
  if (!String(checkNumber || "").trim()) return "Enter the check or reference number.";
  if (!REFUND_METHODS.some((m) => m.value === method)) return "Choose how the refund was paid.";
  return null;
}
