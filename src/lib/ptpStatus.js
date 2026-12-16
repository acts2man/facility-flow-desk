/**
 * ptpStatus — the one place `promise_to_pay.status` is turned into words and
 * colour.
 *
 * The column carries SIX values and every one of them has to render:
 *
 *   pending    — the date has not arrived yet. Still a live promise.
 *   kept       — the money came, on or before the promised date.
 *   kept_late  — the money came, after the promised date. Paid, but the date
 *                slipped, and a collector needs to see the difference.
 *   partial    — some of the promised money came, not all of it.
 *   broken     — the date passed and nothing qualifying arrived.
 *   recorded   — NOT A PROMISE. A remittance import writes one of these to
 *                record that a payment landed against an invoice; nobody ever
 *                committed to anything. It is labelled "Payment recorded" and
 *                styled neutrally so it can never be read as a kept promise or
 *                counted as a broken one. `isPromise()` is the guard: anything
 *                that treats a row as a commitment must ask first.
 *
 * An unknown value is echoed back rather than swallowed — a status this build
 * has not met yet should look odd on screen, not silently render as "Pending".
 */

/** Every status the column can hold, in ladder order. */
export const PTP_STATUSES = ["pending", "kept", "kept_late", "partial", "broken", "recorded"];

export const PTP_STATUS_LABEL = {
  pending: "Pending",
  kept: "Kept",
  kept_late: "Kept late",
  partial: "Partial",
  broken: "Broken",
  recorded: "Payment recorded",
};

/**
 * Badge colours. `recorded` is deliberately the only NEUTRAL one: it is a
 * bookkeeping fact, not a commitment anyone made or missed, so it must not read
 * green (kept) or red (broken).
 */
export const PTP_STATUS_BADGE = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  kept: "bg-emerald-50 text-emerald-700 border-emerald-200",
  kept_late: "bg-teal-50 text-teal-700 border-teal-200",
  partial: "bg-blue-50 text-blue-700 border-blue-200",
  broken: "bg-red-50 text-red-700 border-red-200",
  recorded: "bg-slate-50 text-slate-600 border-slate-200",
};

/** Human label for a status. Unknown values come back verbatim. */
export function ptpStatusLabel(status) {
  if (!status) return PTP_STATUS_LABEL.pending;
  return PTP_STATUS_LABEL[status] || String(status);
}

/** Badge classes for a status. Unknown values get the neutral treatment. */
export function ptpStatusBadgeClass(status) {
  return PTP_STATUS_BADGE[status] || PTP_STATUS_BADGE.recorded;
}

/**
 * Is this row an actual commitment someone made?
 *
 * False for `recorded`, which is a remittance line wearing the promise table's
 * clothes. Anything that counts promises, chases a broken one, or offers to
 * edit "the promise" must exclude those rows.
 */
export function isPromise(statusOrRow) {
  const status =
    statusOrRow && typeof statusOrRow === "object" ? statusOrRow.status : statusOrRow;
  return status !== "recorded";
}

/**
 * The promise a new "Promise to pay" may overwrite: only one still pending.
 * A kept, partial or broken promise is history (2026-12-16 meeting): saving a
 * new promise must add a row, never rewrite that one back to pending.
 */
export function editablePromise(rows) {
  return (rows || []).find((p) => p && p.status === "pending") || null;
}

/** Has the promise been settled by money arriving, in full or in part? */
export function isSettled(status) {
  return status === "kept" || status === "kept_late" || status === "partial";
}
