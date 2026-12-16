// How an outside placement company is paid, per paying LLC (owner, 2026-12-15).
// Reference information only: it never records or changes a payment.
// The method list and the "details required" rule mirror
// placement_company_payment_method_save() in migration 20261216072500; the test
// placementPaymentMethods.test.js fails if they drift.

export const COMPANY_PAY_METHODS = [
  { value: "zelle", label: "Zelle", detailsLabel: "Zelle phone or email", needsDetails: true },
  { value: "ach", label: "ACH / direct deposit", detailsLabel: "Bank / account info (optional)", needsDetails: false },
  { value: "check", label: "Check", detailsLabel: "Mail to (optional)", needsDetails: false },
  { value: "invoice_link", label: "Pay through their invoice link", detailsLabel: "Invoice link or where it comes from", needsDetails: true },
  { value: "other", label: "Other", detailsLabel: "What to do", needsDetails: true },
];

export function companyPayMethodLabel(value) {
  return COMPANY_PAY_METHODS.find((m) => m.value === value)?.label || value || "";
}

export function methodNeedsDetails(value) {
  return !!COMPANY_PAY_METHODS.find((m) => m.value === value)?.needsDetails;
}

/** Why Save is disabled, or null. */
export function paymentMethodBlocker({ llcId, method, details } = {}) {
  if (!llcId) return "Choose the paying company.";
  if (!method) return "Choose a method.";
  if (methodNeedsDetails(method) && !String(details || "").trim()) return "Add the details.";
  return null;
}

/**
 * Groups saved rows by paying LLC. When selectedLlc is given, that LLC comes first
 * and is marked `selected`; the rest follow by name.
 */
export function groupMethodsByLlc(rows, selectedLlc) {
  const map = new Map();
  for (const r of rows || []) {
    if (!map.has(r.llc_id)) map.set(r.llc_id, { llc_id: r.llc_id, llc_name: r.llc_name || r.llc_id, methods: [] });
    map.get(r.llc_id).methods.push(r);
  }
  const groups = [...map.values()].map((g) => ({ ...g, selected: !!selectedLlc && g.llc_id === selectedLlc }));
  groups.sort((a, b) => (b.selected - a.selected) || String(a.llc_name).localeCompare(String(b.llc_name)));
  return groups;
}
