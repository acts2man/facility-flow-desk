/**
 * normalizeForMatch — single source of truth for payee name/description
 * normalization used by:
 *   - The Vendor form's PaymentAliasesEditor when saving a typed alias
 *   - The /payee-matching UI when surfacing normalized strings (display)
 *
 * The Deno engine (base44/functions/runPayeeAutoMatch/entry.ts) carries
 * a byte-for-byte copy inline because Deno can't cross-import from this
 * frontend module. They MUST stay in sync — tracked as FU-34.
 *
 * Conservative on purpose: better to miss a match than mis-match. Strips
 * combining accent marks (NFD), lowercases, collapses non-alphanumeric
 * runs to a single space, and trims.
 */
export function normalizeForMatch(s) {
  if (!s) return "";
  return String(s)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
