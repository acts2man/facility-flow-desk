/**
 * Manual-only bank accounts.
 *
 * A bank account flagged `exclude_from_auto_coding` (today: Chase 1053, the Bed
 * Lease account of Sacramento Senior Care LLC) is coded by hand. Its pending rows
 * are never classified into either "ready to code" group, so no "Accept all" can
 * touch them, and the Accept-all coders refuse them as a second line of defense.
 * Manual coding (the Code button, the bulk bar a person fills in) is unchanged.
 *
 * Database twin: apply_vendor_rules skips the same rows.
 *
 * Tolerant of the column not existing yet: the frontend can be live before the
 * migration, and an account without the field is simply not manual-only.
 */

/** Returns (transaction) => true when the row's bank account is manual-only. */
export function buildManualOnlyChecker(bankAccounts) {
  const flagged = new Set();
  for (const a of Array.isArray(bankAccounts) ? bankAccounts : []) {
    if (a && a.id && a.exclude_from_auto_coding === true) flagged.add(a.id);
  }
  return (t) => !!(t && t.bank_account_id && flagged.has(t.bank_account_id));
}
