/**
 * Display name to send under when the user picks a From address in a
 * composer. Name and address always come from the same From option, so a
 * switch can never send as e.g. "Billing Department <njohnson@…>".
 * Falls back to `fallback` only when the address is not one of the options.
 */
export function fromNameForAddress(options, email, fallback = "") {
  const key = String(email || "").trim().toLowerCase();
  const match = (options || []).find((o) => String(o?.email || "").trim().toLowerCase() === key);
  return match?.name || fallback;
}
