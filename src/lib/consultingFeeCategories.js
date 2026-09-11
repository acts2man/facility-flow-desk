// Shared category codes for the Profitability "Before consulting" toggle.
//
// 560 "Consulting Fees" (expense) is what LLCs pay Sacramento Senior Care for
// discretionary consulting — sized to available cash, not a cost of running
// the home, so it swamps operating profit when included.
//
// 670 "Consulting Fee Income" (income) is the receiving side on Sacramento
// Senior Care LLC's own books. As of 2026-09-11 it exists in expense_category
// but has NEVER been used by any transaction_allocation — so there is no
// current double-count risk in the consolidated view. It is included here so
// that the day it DOES get coded, the toggle excludes both sides automatically
// instead of silently double-counting consolidated profit.
//
// Add future codes here (never inline elsewhere) so the toggle picks them up
// everywhere it's used without hunting through the Profitability page.
export const CONSULTING_FEE_EXPENSE_CODE = "560";
export const CONSULTING_FEE_INCOME_CODE = "670";

export const CONSULTING_FEE_CATEGORY_CODES = new Set([
  CONSULTING_FEE_EXPENSE_CODE,
  CONSULTING_FEE_INCOME_CODE,
]);

export function isConsultingFeeCategory(code) {
  return CONSULTING_FEE_CATEGORY_CODES.has(String(code ?? "").trim());
}
