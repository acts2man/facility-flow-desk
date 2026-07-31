// Pure formatting helpers for the read-only billing Rate History panel
// (src/components/billing/BillingRateHistory.jsx). Kept out of the component so
// the timezone and numeric-comparison rules below are unit-testable.

const LA_TIMEZONE = "America/Los_Angeles";

/**
 * Format an `occurred_at` timestamptz as "MMM d, yyyy h:mm a" in Pacific time.
 *
 * PostgREST returns timestamptz carrying a real UTC offset — this project's DB
 * session is America/Los_Angeles, so the string looks like
 * "2026-07-30T09:12:00-07:00" and does NOT end in "Z". Parse it exactly as it
 * arrives. Do NOT add a guard like `value.endsWith("Z") || value.includes("+")`
 * to decide whether to append "Z": a negative-offset string fails that test and
 * gets corrupted into "…-07:00Z", i.e. Invalid Date. `new Date()` already
 * understands the offset; `timeZone` below does the Pacific rendering.
 */
export function formatRateHistoryTimestamp(value) {
  if (!value) return "—";
  let d = new Date(value);
  if (isNaN(d.getTime())) {
    // Only reached if the value is not in the ISO form PostgREST emits (e.g. the
    // raw Postgres text form "2026-07-21 08:51:54.75-07", whose space separator
    // and bare-hour offset Safari/Firefox reject). This repairs the SHAPE only —
    // the zone the string already carries is preserved, never replaced.
    const repaired = String(value)
      .trim()
      .replace(" ", "T")
      .replace(/([+-]\d{2})$/, "$1:00");
    d = new Date(repaired);
    if (isNaN(d.getTime())) return "—";
  }
  const datePart = d.toLocaleDateString("en-US", {
    timeZone: LA_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timePart = d.toLocaleTimeString("en-US", {
    timeZone: LA_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${datePart} ${timePart}`;
}

/**
 * Postgres `numeric` arrives over PostgREST as a STRING ("5459.80") — verified
 * against live rows. Normalize before comparing or formatting; "5459.80" >
 * "5459.7" would otherwise compare lexically and color the arrow backwards.
 * Returns null for a missing rate (old_rate is null on an 'insert' row).
 */
export function toRateNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

/** US currency, always 2 decimals. "—" when the rate is absent. */
export function formatRate(v) {
  const n = toRateNumber(v);
  if (n === null) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const RATE_TYPE_LABELS = { monthly: "/mo", daily: "/day" };

/** 'monthly' → "/mo", 'daily' → "/day"; anything else passes through. */
export function rateTypeLabel(rateType) {
  return RATE_TYPE_LABELS[rateType] || rateType || "—";
}

/**
 * How a row should render its Change cell.
 *   'none'  — no rates recorded at all (real rows exist like this)
 *   'set'   — an insert, or an update from nothing: "Set to $X"
 *   'up' | 'down' | 'flat' — an update: "$old → $new", colored by direction
 */
export function rateChangeKind(row) {
  const oldRate = toRateNumber(row?.old_rate);
  const newRate = toRateNumber(row?.new_rate);
  if (oldRate === null && newRate === null) return "none";
  if (row?.action === "insert" || oldRate === null) return "set";
  if (newRate === null || newRate === oldRate) return "flat";
  return newRate > oldRate ? "up" : "down";
}
