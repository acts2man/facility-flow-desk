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
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: LA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
