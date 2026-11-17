// Bed-lease payout obligations: pure helpers for the Edit amount / Cancel
// actions, the Cancelled section, and resident-name fallback.
//
// 'cancelled' is an existing obligation status. A cancelled row is never
// deleted and never counts as unpaid; only 'pending_mc' rows can be edited or
// cancelled (the RPCs enforce the same rule in the database).

/** What the screen shows when a resident row cannot be found. Never a uuid. */
export const UNKNOWN_RESIDENT = "Unknown resident";

/** Unpaid = neither paid nor cancelled. */
export function isUnpaidObligation(o) {
  return !!o && o.status !== "paid" && o.status !== "cancelled";
}

export function isCancelledObligation(o) {
  return !!o && o.status === "cancelled";
}

/** Edit amount / Cancel are offered on pending_mc rows only. */
export function canAdjustObligation(o) {
  return !!o && o.status === "pending_mc";
}

/** Split an obligation list into the active ones and the cancelled ones. */
export function splitCancelled(obligations) {
  const active = [];
  const cancelled = [];
  for (const o of obligations || []) {
    (isCancelledObligation(o) ? cancelled : active).push(o);
  }
  return { active, cancelled };
}

/** Notes are stored as "part | part | part"; show each part on its own line. */
export function noteLines(notes) {
  return String(notes ?? "")
    .split(" | ")
    .map(s => s.trim())
    .filter(Boolean);
}

/** The text after "Cancelled M/D/YY — " in the last cancel note, else all notes. */
export function cancelReason(notes) {
  const lines = noteLines(notes);
  const hit = [...lines].reverse().find(l => /^Cancelled\s/.test(l));
  return hit ?? lines.join(" | ");
}

/** null when the reason is acceptable, else the message to show. */
export function reasonError(reason) {
  return String(reason ?? "").trim() ? null : "A reason is required";
}

/**
 * Parse a typed dollar amount. Returns a number rounded to cents, or null when
 * it is blank, not a number, or not greater than zero.
 */
export function parseAmount(text) {
  const cleaned = String(text ?? "").replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/** Map of resident id → trimmed "First Last" (rows without a name are left out). */
export function residentNameMap(rows) {
  const m = {};
  for (const r of rows || []) {
    const name = `${r?.first_name || ""} ${r?.last_name || ""}`.trim();
    if (r?.id && name) m[r.id] = name;
  }
  return m;
}

/** A name for the id, or UNKNOWN_RESIDENT. Never returns any part of the id. */
export function residentLabel(nameById, id) {
  return (id && nameById?.[id]) || UNKNOWN_RESIDENT;
}

/** Split ids into chunks so an `id IN (...)` URL stays well under request limits. */
export function chunk(ids, size = 40) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
