// Repair-cycle ledger: at most MAX_REPAIRS repair attempts per distinct failure.
// A "failure" is identified by a signature: the failing output with volatile parts
// (line numbers, timings, hex ids, timestamps, absolute paths) removed. The same
// failure coming back after three repair cycles means the approach is wrong, so the
// agent must stop and escalate instead of looping.
import { createHash } from "node:crypto";

export const MAX_REPAIRS = 3;

export function normalizeFailure(text) {
  return String(text || "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\/[\w.\-@/]+\/(src|supabase|scripts|docs)\//g, "$1/")
    .replace(/:\d+(:\d+)?/g, ":N")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?\b/g, "TS")
    .replace(/\b\d+(\.\d+)?\s?(ms|s)\b/g, "T")
    .replace(/\b[0-9a-f]{7,40}\b/g, "H")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function signatureOf(text) {
  return createHash("sha1").update(normalizeFailure(text)).digest("hex").slice(0, 12);
}

/** Record one repair attempt. Returns { state, attempt, allowed, message }. */
export function recordRepair(state, signature, note = "") {
  const next = { failures: { ...(state?.failures || {}) } };
  const prev = next.failures[signature] || { attempts: 0, notes: [] };
  const attempts = prev.attempts + 1;
  next.failures[signature] = { attempts, notes: [...prev.notes, note].slice(-MAX_REPAIRS) };
  const allowed = attempts <= MAX_REPAIRS;
  return {
    state: next,
    attempt: attempts,
    allowed,
    message: allowed
      ? `REPAIR ${attempts}/${MAX_REPAIRS} for failure ${signature}.`
      : `STOP: failure ${signature} has already had ${MAX_REPAIRS} repair cycles. Do not try a fourth. Report the failure, what each attempt changed, and your diagnosis to the owner.`,
  };
}
