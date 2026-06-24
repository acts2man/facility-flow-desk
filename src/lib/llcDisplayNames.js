/**
 * Display-only LLC label overrides.
 *
 * Render-time relabel ONLY — the legal `llc.name` in the database is the source
 * of truth and is never changed. Use this for friendly operating names on
 * operational screens (Expense Coding, Card Holders). Do NOT use it on
 * legal/tax-facing surfaces (invoices, statements, 1099s) — those must show the
 * legal name.
 */
export const LLC_DISPLAY_OVERRIDES = {
  "LLC-0002": "Abundant Peace",          // legal: "1 North American Investment Company LLC"
  "LLC-0004": "Golden Legacy Elderly Care", // legal: "Diana Garcia (Sole Proprietor)"
};

/**
 * Friendly display name for an LLC. Accepts either an LLC object (with
 * `llc_id` + `name`) or a bare `llc_id` code string. Returns the override when
 * one exists, else the legal name, else the code.
 */
export function llcDisplayName(llc) {
  const code = typeof llc === "string" ? llc : llc?.llc_id;
  const legal = typeof llc === "string" ? undefined : llc?.name;
  return LLC_DISPLAY_OVERRIDES[code] || legal || code;
}
