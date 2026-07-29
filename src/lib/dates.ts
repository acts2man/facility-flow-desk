import { format } from "date-fns";

/**
 * Format a timestamptz (or any Date-parseable) value for display.
 *
 * Renders in the browser's LOCAL timezone. Supabase returns timestamptz values
 * already carrying their own offset (e.g. "2026-07-29T10:30:00-07:00"), so
 * `new Date(value)` parses the correct instant with no manual offset math and no
 * UTC coercion — do NOT append "Z" or otherwise mutate the string first; doing
 * so corrupts negative (Pacific) offsets into an invalid date.
 *
 * A null / undefined / unparseable value renders the `fallback` em dash instead
 * of the string "Invalid Date". The parse guard is a safety net, not the fix:
 * feed this well-formed timestamptz values.
 */
export function formatTimestamp(
  value?: string | number | Date | null,
  fallback = "—",
): string {
  if (!value) return fallback;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? fallback : format(d, "MMM d, yyyy h:mm a");
}
