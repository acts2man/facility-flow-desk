// Single source of truth for deriving a *calendar date* on the client.
//
// TIMEZONE RULE (see CLAUDE.md): calendar dates are derived in Postgres as
//   (now() at time zone 'America/Los_Angeles')::date
// When a calendar date must be produced on the client instead of by the
// database, it MUST come from todayLA() below — never from
// `new Date().toISOString().slice(0, 10)` / `.split("T")[0]`, which yield the
// UTC date and roll forward to "tomorrow" between ~4pm PT and midnight.
//
// This mirrors the proven server-side helper todayPT() in
// supabase/functions/triggerCatchUpOnProfileCreate/index.ts.

const LA_TIMEZONE = "America/Los_Angeles";

/**
 * Today's calendar date in America/Los_Angeles as 'YYYY-MM-DD'.
 *
 * 'en-CA' formats as ISO-style YYYY-MM-DD, and timeZone pins the wall-clock
 * day to Pacific regardless of where the browser (or a Deno/UTC runtime) sits.
 *
 * @returns {string} e.g. '2026-07-24'
 */
export function todayLA() {
  return laDateOf(new Date());
}

/**
 * The Pacific calendar date an arbitrary instant falls on, as 'YYYY-MM-DD'.
 *
 * Same rule as todayLA(), for a timestamp that is NOT now — e.g. reducing a
 * timestamptz column (`requested_at`) to the calendar day it happened on, which
 * a UTC `.toISOString().slice(0,10)` gets wrong for anything logged between
 * ~4pm PT and midnight.
 *
 * @param {Date|string|number} instant
 * @returns {string|null} e.g. '2026-07-24', or null when unparseable
 */
export function laDateOf(instant) {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: LA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Format a plain calendar date ('YYYY-MM-DD', e.g. a Postgres `date` column)
 * exactly as stored. `new Date('2026-10-19')` is UTC midnight, which shows as
 * Oct 18 in Pacific; this reads the parts directly so the day never shifts.
 * A full timestamp is reduced to its leading date part first.
 *
 * @param {string} ymd  'YYYY-MM-DD' (anything after the date is ignored)
 * @param {"MMM d"|"MMM d, yyyy"} [pattern]
 * @returns {string|null} e.g. 'Oct 19' / 'Oct 19, 2026', or null when unparseable
 */
export function formatPlainDate(ymd, pattern = "MMM d") {
  const m = typeof ymd === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd) : null;
  if (!m) return null;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return null;
  const day = Number(m[3]);
  return pattern === "MMM d, yyyy" ? `${month} ${day}, ${m[1]}` : `${month} ${day}`;
}
