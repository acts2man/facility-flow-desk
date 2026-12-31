// Maintenance Payouts: pure rules for the /maintenance-payouts page and the maintenance log.
// The database holds the same pay-method list (maintenance_payout_mark_paid, maintenance_vendor.pay_method CHECK,
// migration 20261231063700); maintenancePayouts.test.js fails if the two drift.

export const PAY_METHODS = [
  { value: "zelle", label: "Zelle" },
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "card", label: "Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];
export const PAY_METHOD_VALUES = PAY_METHODS.map((m) => m.value);

export function payMethodLabel(value) {
  if (!value) return "";
  const hit = PAY_METHODS.find((m) => m.value === String(value).trim().toLowerCase());
  return hit ? hit.label : String(value);
}

/** "Zelle" typed by hand -> "zelle", so the select shows it. Other typed text is kept as it is. */
export function normalizePayMethod(value) {
  const v = String(value ?? "").trim();
  return PAY_METHOD_VALUES.includes(v.toLowerCase()) ? v.toLowerCase() : (value ?? "");
}

/** Pay-method options, plus an old free-text value so editing an old row never loses it. */
export function payMethodOptions(current) {
  const v = String(current || "").trim();
  if (!v || PAY_METHOD_VALUES.includes(v.toLowerCase())) return PAY_METHODS;
  return [...PAY_METHODS, { value: v, label: `${v} (typed earlier)` }];
}

/** The kinds of work Troy named first, then the rest. Stored as the label text in facility_maintenance.category. */
export const MAINTENANCE_CATEGORIES = [
  "Pest control", "HVAC repair", "HVAC service", "Appliance repair", "Appliance replacement",
  "Plumbing", "Electrical", "Handyman / general repair", "Landscaping", "Other",
];

export function categoryOptions(current) {
  const opts = MAINTENANCE_CATEGORIES.map((c) => ({ value: c, label: c }));
  const v = String(current || "").trim();
  if (!v || MAINTENANCE_CATEGORIES.some((c) => c.toLowerCase() === v.toLowerCase())) return opts;
  return [...opts, { value: current, label: `${v} (typed earlier)` }];
}

/** Picking a maintenance vendor on the log fills the name and, if blank, how they are paid. */
export function applyVendorPick(form, vendor) {
  if (!vendor) return { ...form, maint_vendor_id: "" };
  const next = { ...form, maint_vendor_id: vendor.id, vendor_name: vendor.name };
  if (!String(form.payment_method || "").trim() && vendor.pay_method) next.payment_method = vendor.pay_method;
  if (!String(form.category || "").trim() && vendor.specialty) {
    const s = vendor.specialty.toLowerCase();
    const hit = s.includes("pest") ? "Pest control"
      : s.includes("replacement") ? "Appliance replacement"
      : s.includes("appliance") ? "Appliance repair"
      : s.includes("hvac") ? "HVAC repair" : null;
    if (hit) next.category = hit;
  }
  return next;
}

/** Group queue items by vendor, unpaid first; totals per vendor and overall. */
export function groupQueue(items = []) {
  const unpaid = items.filter((i) => !i.paid);
  const byVendor = new Map();
  for (const i of unpaid) {
    const k = i.vendor || "Vendor not named";
    if (!byVendor.has(k)) byVendor.set(k, { vendor: k, items: [], total: 0, payment_note: i.payment_note || null });
    const g = byVendor.get(k);
    g.items.push(i);
    g.total += Number(i.amount) || 0;
    if (!g.payment_note && i.payment_note) g.payment_note = i.payment_note;
  }
  const groups = [...byVendor.values()].sort((a, b) => b.total - a.total);
  const total = groups.reduce((s, g) => s + g.total, 0);
  return { groups, total: Math.round(total * 100) / 100, count: unpaid.length, paid: items.filter((i) => i.paid) };
}

/** Client mirror of the server's Mark paid checks, so the button can say why it is grey. */
export function markPaidBlocker({ method, payDate, reference, today }) {
  if (!PAY_METHOD_VALUES.includes(method)) return "Pick how the vendor was paid.";
  if (!payDate) return "Pick the date it was paid.";
  if (today && payDate > today) return "The paid date can't be in the future.";
  if (method === "check" && !String(reference || "").trim()) return "Type the check number.";
  if (String(reference || "").trim().length > 80) return "Keep the confirmation or check number to 80 characters.";
  return null;
}
