/**
 * Check Register search + duplicate-number rules.
 *
 * Both live here rather than inline in CheckRegister.jsx because they are pure
 * string/row predicates worth pinning with tests — the search regressed silently
 * (a known $6,000 outstanding check returned "0 of 446" when its amount was
 * typed) and the duplicate rule guards a write.
 */

/**
 * Normalize one side of a search comparison: lowercase, then strip `$` and `,`.
 *
 * Applied to BOTH the typed query and the row haystack so currency reduces to a
 * single canonical form. A $6,000.00 check is stored as 6000 and rendered as
 * "$6,000.00"; after this pass the row carries "6000 6000.00" and every way an
 * operator might type it — "6000", "6,000", "$6,000.00", "6000.00" — reduces to
 * a needle that is a substring of it.
 *
 * The decimal point is deliberately KEPT: "6000.00" needs it to stay distinct.
 */
export function normalizeCheckSearch(value) {
  return String(value ?? "").toLowerCase().replace(/[$,]/g, "");
}

/**
 * Build the searchable haystack for one check_register row.
 *
 * Payee (vendor display/legal name) and memo are the original fields and behave
 * exactly as before. Added: check_number, llc_id, and the amount in raw and
 * formatted forms.
 *
 * Amount is emitted twice on purpose. `String(amt)` gives the bare integer form
 * ("6000") and `toFixed(2)` gives the cents form ("6000.00"); a query of "6000"
 * is a substring of the latter anyway, but the pair keeps whole-dollar and
 * cents queries symmetrical without depending on which one happens to nest.
 *
 * @param {object} entry  check_register row
 * @param {object} vendor resolved Vendor for entry.vendor_id (may be undefined —
 *   non-vendor refund payees carry their name in memo, which is already indexed)
 */
export function buildCheckSearchHaystack(entry, vendor) {
  const amt = Number(entry?.amount || 0);
  return normalizeCheckSearch([
    vendor?.display_name || "",
    vendor?.legal_name || "",
    entry?.memo || "",
    entry?.check_number || "",
    entry?.llc_id || "",
    String(amt),
    amt.toFixed(2),
  ].join(" "));
}

/**
 * Plain substring match — no fuzzy matching, no token scoring.
 *
 * Substring is also what makes check numbers work in both directions: the row
 * stores "0042" verbatim, so searching "0042" hits it and so does "42".
 */
export function matchesCheckSearch(entry, vendor, query) {
  const q = normalizeCheckSearch(query).trim();
  if (!q) return true;
  return buildCheckSearchHaystack(entry, vendor).includes(q);
}

/**
 * A check number is unique PER BANK ACCOUNT by definition, so recording the same
 * number twice on one account is always an error — it inflates the outstanding
 * balance with money that was never spent. Returns the offending register row, or
 * null when the number is free.
 *
 * Two rules that are easy to get wrong:
 *  - Numbers compare as TRIMMED STRINGS, never as numbers. "0042" and "42" are
 *    different checks off the same book and must not collide. (Note this is the
 *    opposite of the SEARCH helpers above, where "42" deliberately finds check
 *    0042 — a substring lookup and an identity test are different questions.)
 *  - A VOID check releases its number. Voiding is the documented way to correct a
 *    misrecorded check and then re-enter it, so void rows never block reuse.
 * The same number on a DIFFERENT bank account is legitimate and stays allowed.
 *
 * Note the caller passes the page's full unfiltered register list, which DOES
 * contain void rows — the status filter here is load-bearing.
 *
 * @returns {object|null} the offending row, or null when the number is free
 */
export function findDuplicateCheck(entries, { bankAccountId, checkNumber }) {
  const num = String(checkNumber ?? "").trim();
  if (!bankAccountId || !num) return null;
  return (entries || []).find(e =>
    e?.bank_account_id === bankAccountId &&
    e?.status !== "void" &&
    String(e?.check_number ?? "").trim() === num
  ) || null;
}

/**
 * Same check number + same amount + same payee, but on a DIFFERENT bank
 * account. Unlike findDuplicateCheck this is NOT a uniqueness violation (the
 * same number is perfectly legal on two different accounts) — it is a
 * copy/paste smell: someone recording a check plausibly picked the wrong
 * account. Non-blocking by design; the caller shows this as a warning, not a
 * save-blocking error.
 *
 * "Same payee" compares vendor_id when both rows have one (a payment or a
 * vendor-payee refund); a non-vendor refund payee (memo-only) is compared by
 * the trimmed, case-insensitive memo text instead, since that is the only
 * place its identity lives.
 *
 * Amount is compared to the cent (rounded) so floating point noise never
 * produces a false negative.
 *
 * @param {object[]} entries        full unfiltered check_register list
 * @param {object} query
 * @param {string} query.bankAccountId   the account THIS check is being saved to
 * @param {string|number} query.checkNumber
 * @param {number} query.amount
 * @param {string|null} [query.vendorId]
 * @param {string|null} [query.memo]     used only when vendorId is absent
 * @param {string|null} [query.excludeEntryId]  skip this row (editing itself)
 * @param {boolean} [query.requirePayeeMatch]   default true. When the caller
 *   has no reliable payee identity to compare (e.g. RecordPaymentDialog, which
 *   knows a worker but not which check_register.vendor_id that maps to), pass
 *   false to match on check number + amount + different account alone.
 * @returns {object|null} the offending row, or null when nothing matches
 */
export function findDuplicateCheckDifferentAccount(entries, {
  bankAccountId, checkNumber, amount, vendorId = null, memo = null, excludeEntryId = null,
  requirePayeeMatch = true,
}) {
  const num = String(checkNumber ?? "").trim();
  const amt = Math.round((Number(amount) || 0) * 100);
  if (!bankAccountId || !num || !amt) return null;
  const payeeKey = (vendorId || "").trim() || String(memo ?? "").trim().toLowerCase();
  if (requirePayeeMatch && !payeeKey) return null;

  return (entries || []).find(e => {
    if (!e || e.id === excludeEntryId) return false;
    if (e.status === "void") return false;
    if (e.bank_account_id === bankAccountId) return false; // same account is findDuplicateCheck's job
    if (String(e.check_number ?? "").trim() !== num) return false;
    if (Math.round((Number(e.amount) || 0) * 100) !== amt) return false;
    if (!requirePayeeMatch) return true;
    const rowPayeeKey = (e.vendor_id || "").trim() || String(e.memo ?? "").trim().toLowerCase();
    return rowPayeeKey === payeeKey;
  }) || null;
}
