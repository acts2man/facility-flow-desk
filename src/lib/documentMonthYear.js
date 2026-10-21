// Document Month/Year for resident documents (resident_document.document_month_year).
//
// Stored as a date on the first of the month ("2026-10-01"); the column's
// CHECK refuses any other day. NULL = not set (older documents). The Upload
// dialog requires both month and year; the Edit dialog allows neither, but
// never just one. Pure string handling: no Date objects, so no timezone shift.

export const MONTH_OPTIONS = [
  { value: "01", label: "January" },
  { value: "02", label: "February" },
  { value: "03", label: "March" },
  { value: "04", label: "April" },
  { value: "05", label: "May" },
  { value: "06", label: "June" },
  { value: "07", label: "July" },
  { value: "08", label: "August" },
  { value: "09", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
];

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Years offered in the picker, newest first: next year back to `span` years ago.
export function yearOptions(currentYear, span = 15) {
  const out = [];
  for (let y = currentYear + 1; y >= currentYear - span; y--) out.push(String(y));
  return out;
}

// "01".."12" + "2026" → "2026-01-01". Returns null unless both parts are valid.
export function toMonthYearDate(month, year) {
  if (!/^(0[1-9]|1[0-2])$/.test(month || "") || !/^\d{4}$/.test(year || "")) return null;
  return `${year}-${month}-01`;
}

// "2026-10-01" (or a longer ISO string) → { month: "10", year: "2026" };
// empty parts when unset or unreadable.
export function fromMonthYearDate(value) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-/.exec(value || "");
  return m ? { month: m[2], year: m[1] } : { month: "", year: "" };
}

// "2026-10-01" → "Oct 2026"; "" when unset.
export function formatMonthYear(value) {
  const { month, year } = fromMonthYearDate(value);
  return month ? `${SHORT_MONTHS[Number(month) - 1]} ${year}` : "";
}

// Validates a month/year pair. required=true (upload): both needed.
// required=false (edit): both or neither.
// Returns { ok, value, error } where value is the date to save (or null).
export function resolveMonthYear(month, year, { required }) {
  const hasMonth = !!month;
  const hasYear = !!year;
  if (!hasMonth && !hasYear) {
    return required
      ? { ok: false, value: null, error: "Choose the document month and year." }
      : { ok: true, value: null, error: null };
  }
  if (!hasMonth || !hasYear) {
    return { ok: false, value: null, error: "Choose both a month and a year, or leave both blank." };
  }
  const value = toMonthYearDate(month, year);
  return value ? { ok: true, value, error: null } : { ok: false, value: null, error: "Invalid month or year." };
}
