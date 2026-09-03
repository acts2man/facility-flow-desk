// "Revised SBA needed after transfer" — the shared rules behind the alert's
// Resolve flow.
//
// WHY THIS EXISTS
// The alert (alert_type 'revised_sba_needed') is raised every morning by the
// Postgres function sync_revised_sba_alerts() whenever an active MasterCare
// Long-Term resident's `resident.sba_received_at` predates their most recent
// `move_history.move_in_date`. Stamping `system_alert.resolved_at` alone does
// NOT clear it — the resident record still carries the stale SBA date, so the
// same alert is re-raised the next morning. The only thing that closes the
// loop is writing a post-transfer date onto `resident.sba_received_at`, which
// the function's auto-resolve branch then sees.
//
// The helpers below are pure so the date rules can be pinned by unit tests
// rather than clicked through the UI.

import { format, parseISO } from "date-fns";

export const REVISED_SBA_ALERT_TYPE = "revised_sba_needed";

/**
 * The most recent move-in date across a resident's move_history rows.
 *
 * Mirrors the `ORDER BY mh.move_in_date DESC LIMIT 1` the alert function uses.
 * `move_history.move_in_date` is a Postgres `date`, so it arrives as a plain
 * 'YYYY-MM-DD' string and sorts correctly lexicographically.
 *
 * @param {Array<{move_in_date?: string}>} moves
 * @returns {string|null} 'YYYY-MM-DD', or null when the resident has no moves
 */
export function lastMoveInDate(moves) {
  let latest = null;
  for (const m of moves || []) {
    const d = m?.move_in_date;
    if (!d) continue;
    if (!latest || d > latest) latest = d;
  }
  return latest;
}

/**
 * The timestamp to write into `resident.sba_received_at` for a date the user
 * typed.
 *
 * `sba_received_at` is `timestamptz`, but two different readers reduce it to a
 * calendar day and they must agree:
 *   - sync_revised_sba_alerts() compares `sba_received_at::date` against
 *     move_in_date. Supabase runs in UTC, so that is the UTC calendar day.
 *   - The UI displays it via laDateOf() (src/lib/dateLA.js), i.e. the PACIFIC
 *     calendar day.
 * Storing bare midnight ('2026-09-01' -> 2026-09-01T00:00:00Z) satisfies the
 * first and breaks the second: midnight UTC is 4pm PT the PREVIOUS day, so the
 * field would read back a day early. Anchoring at NOON UTC lands mid-morning
 * UTC and early-morning Pacific on the same calendar day, so both readers see
 * exactly the date that was entered.
 *
 * @param {string} dateStr 'YYYY-MM-DD'
 * @returns {string|null} ISO timestamp, or null for an empty/malformed date
 */
export function sbaReceivedTimestamp(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || "")) return null;
  return `${dateStr}T12:00:00.000Z`;
}

/** 'YYYY-MM-DD' -> 'Sep 1, 2026'. Falls back to the raw string. */
export function formatSbaDate(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), "MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

/**
 * Validate the "Revised SBA received date" the user entered.
 *
 * A date BEFORE the transfer is exactly the state the alert is complaining
 * about, so accepting one would resolve the alert only for it to be re-raised
 * the next morning. Equality is allowed: the alert re-raises on
 * `move_in_date > sba_received_at::date`, which is false when they match.
 *
 * @param {{receivedDate?: string, lastMoveIn?: string|null}} args
 * @returns {{ok: boolean, error: string|null}}
 */
export function validateRevisedSbaDate({ receivedDate, lastMoveIn }) {
  if (!receivedDate) {
    return { ok: false, error: "Enter the date the revised SBA was received." };
  }
  if (lastMoveIn && receivedDate < lastMoveIn) {
    return {
      ok: false,
      error: `The revised SBA must be dated on or after the transfer date (${formatSbaDate(lastMoveIn)}).`,
    };
  }
  return { ok: true, error: null };
}

/**
 * `system_alert.resolved_notes` for a recorded revised SBA — the typed note
 * when there is one, otherwise a self-describing default so the audit trail
 * never reads as an unexplained dismissal.
 */
export function revisedSbaResolveNotes(receivedDate, notes) {
  const typed = (notes || "").trim();
  if (typed) return typed;
  return `Revised SBA recorded ${formatSbaDate(receivedDate)}`;
}
