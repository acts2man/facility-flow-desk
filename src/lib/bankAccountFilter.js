/**
 * Expense Coding: "Bank account" filter.
 *
 * Shown only when the selected LLC has MORE THAN ONE active bank account.
 * Pure helpers, no I/O. The screen applies the filter once, upstream of the
 * grouping, so the list, the group counts, the select-all count and every
 * "Accept all" button act only on the rows that are shown.
 */

export const ALL_ACCOUNTS = "all";

const clean = (v) => (v == null ? "" : String(v).trim());

/**
 * Account name for display. The Bed Lease account is stored as
 * "Sacramento Senior Care LLC - Bed Lease"; the company name is already in the
 * LLC filter next to it, so a leading "<company> - " is dropped when something
 * remains after it ("Bed Lease"). A name equal to the company name stays whole.
 */
export function bankAccountDisplayName(account, llcName) {
  const name = clean(account?.account_name);
  const company = clean(llcName);
  if (company && name.toLowerCase().startsWith(`${company.toLowerCase()} - `)) {
    const rest = clean(name.slice(company.length + 3));
    if (rest) return rest;
  }
  return name;
}

/** "Chase 3809 - Sacramento Senior Care LLC" / "Chase 1053 - Bed Lease". */
export function bankAccountLabel(account, llcName) {
  const head = [clean(account?.bank_name), clean(account?.last_four)].filter(Boolean).join(" ");
  const name = bankAccountDisplayName(account, llcName);
  return [head, name].filter(Boolean).join(" - ") || "Bank account";
}

/**
 * Active bank accounts of the selected LLC. `llcKeys` are the forms the LLC can
 * be stored under (canonical llc_id and entity id).
 */
export function activeAccountsForLlc(bankAccounts, llcKeys) {
  const keys = new Set((llcKeys || []).filter(Boolean));
  if (keys.size === 0) return [];
  return (Array.isArray(bankAccounts) ? bankAccounts : [])
    .filter((a) => a && a.active !== false && keys.has(a.llc_id))
    .sort((a, b) => clean(a.last_four).localeCompare(clean(b.last_four)));
}

/** The dropdown appears only when the selected LLC has more than one active account. */
export function shouldShowBankAccountFilter(accounts) {
  return Array.isArray(accounts) && accounts.length > 1;
}

/** Map bank_account_id -> number of rows. */
export function countRowsByAccount(rows) {
  const counts = new Map();
  for (const t of rows || []) {
    if (!t?.bank_account_id) continue;
    counts.set(t.bank_account_id, (counts.get(t.bank_account_id) || 0) + 1);
  }
  return counts;
}

/**
 * Keep only the rows of the chosen account. "all" (or a choice that is no longer
 * one of the offered accounts) keeps every row, so a stale pick can never hide
 * rows behind a dropdown that is not on screen.
 */
export function applyBankAccountFilter(rows, selectedAccountId, offeredAccounts) {
  const list = Array.isArray(rows) ? rows : [];
  if (!selectedAccountId || selectedAccountId === ALL_ACCOUNTS) return list;
  if (!shouldShowBankAccountFilter(offeredAccounts)) return list;
  if (!offeredAccounts.some((a) => a.id === selectedAccountId)) return list;
  return list.filter((t) => t.bank_account_id === selectedAccountId);
}
