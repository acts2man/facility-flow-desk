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
