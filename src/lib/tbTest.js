// Resident TB test rules (Compliance tab). Pure; the section only draws them.
const dayNumber = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
};

/** Newest test first (by test date, then entry time). */
export function tbSortedRecords(records) {
  return [...(records || [])].sort((a, b) =>
    String(b.test_date || "").localeCompare(String(a.test_date || "")) ||
    String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

/** today is a YYYY-MM-DD Pacific string (todayLA()). Returns null with no record. */
export function tbExpirationStatus(record, today) {
  const exp = dayNumber(record?.expiration_date);
  const now = dayNumber(today);
  if (!record || exp === null || now === null) return null;
  const days = exp - now;
  if (days < 0) return { label: "Expired", days, color: "bg-red-100 text-red-700 border-red-200" };
  if (days <= 30) return { label: "Expiring Soon", days, color: "bg-amber-100 text-amber-700 border-amber-200" };
  return { label: "Current", days, color: "bg-green-100 text-green-700 border-green-200" };
}

/** Plain sentence when the form cannot be saved yet, else null. */
export function tbFormError(f) {
  if (!f?.test_date) return "Enter the test date.";
  if (!f?.expiration_date) return "Enter the expiration date.";
  if (f.expiration_date < f.test_date) return "The expiration date cannot be before the test date.";
  if (f.result !== "pass" && f.result !== "fail") return "Choose pass or fail.";
  return null;
}
