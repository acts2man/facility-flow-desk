// Contractor Welfare expense categories + gift-card → 1099 linkage helpers.
//
// Three expense categories live in the `expense_category` table under a
// "Contractor Welfare" concept (Labor group, leading digit 3 → expense):
//   - Contractor Welfare - Meals                          (standard expense)
//   - Contractor Welfare - Gifts (Non-Cash)               (standard expense)
//   - Contractor Welfare - Gift Cards/Cash (1099 Reportable)  (FLAGGED)
//
// The flagged "Gift Cards/Cash" category is special: when an allocation is
// coded to it, the amount is nonemployee compensation that must feed the
// recipient worker's 1099. Two consequences enforced across the app:
//   1. An allocation coded to this category REQUIRES a staff_id (the worker it
//      was for) — see giftCardRowMissingWorker / allocationsHaveGiftCardWorkerGap.
//   2. The staff profile's "1099 / Payouts YTD" card rolls these allocation
//      amounts into the worker's YTD total (StaffDetail.jsx).
//
// IMPORTANT — keep in sync with the database. The category rows are created via
// SQL (see the PR summary). The gift-card row MUST be inserted with the numeric
// `code` below. If you change the code here, change it in the SQL too, or the
// 1099 linkage and the worker-requirement silently stop matching.
export const CONTRACTOR_WELFARE_GIFT_CARD_CODE = 3720;

// Numeric codes for the full Contractor Welfare block (documentation + future
// use). Only the gift-card code drives behavior today.
export const CONTRACTOR_WELFARE_CODES = {
  meals: 3700,
  giftsNonCash: 3710,
  giftCards1099: CONTRACTOR_WELFARE_GIFT_CARD_CODE,
};

// Is THIS expense_category the gift-card / cash (1099-reportable) one?
// Matches on the numeric code. Tolerates string codes (Radix Select values).
export function isGiftCard1099Category(category) {
  if (!category) return false;
  return Number(category.code) === CONTRACTOR_WELFARE_GIFT_CARD_CODE;
}

// Resolve the gift-card category object from a category list (or null).
export function findGiftCard1099Category(categories) {
  return (categories || []).find(isGiftCard1099Category) || null;
}

// Does an expense_category_id refer to the gift-card category, given the list?
export function isGiftCard1099CategoryId(categories, categoryId) {
  if (!categoryId) return false;
  const cat = (categories || []).find(c => c.id === categoryId);
  return isGiftCard1099Category(cat);
}

// An allocation row is INVALID when it uses the gift-card 1099 category but has
// no staff_id — the worker who received the gift card/cash is required so the
// amount can be attributed to their 1099.
export function giftCardRowMissingWorker(categories, alloc) {
  return isGiftCard1099CategoryId(categories, alloc?.expense_category_id) && !alloc?.staff_id;
}

// Do any allocation rows in the set have the gift-card-without-worker gap?
// Used to gate the Save/Approve buttons.
export function allocationsHaveGiftCardWorkerGap(categories, allocations) {
  return (allocations || []).some(a => giftCardRowMissingWorker(categories, a));
}
