// Notes-only edit of a posted hold (TKT-01087). A third hold_reason_history entry shape:
//   { type: "notes_edited", old_notes, new_notes, changed_by, changed_at }
// It is appended to the history (earlier entries are never rewritten) and never carries a reason or a field,
// so the ER -> Hospital -> SNF chain and the date-correction rows ignore it.

export const HOLD_NOTES_EDIT_TYPE = "notes_edited";

/** True when a history entry records a notes-only edit. */
export function isHoldNotesEdit(entry) {
  return !!entry && typeof entry === "object" && entry.type === HOLD_NOTES_EDIT_TYPE;
}

const clean = (v) => {
  const t = (v ?? "").toString().trim();
  return t === "" ? null : t;
};

/**
 * Build the update for a notes edit. Returns null when the text did not change.
 * Only `notes` and `hold_reason_history` are in the patch: dates, status, reason and billing fields are untouched.
 */
export function buildHoldNotesEdit({ event, newNotes, changedBy, now = new Date() }) {
  const oldNotes = clean(event?.notes);
  const next = clean(newNotes);
  if (oldNotes === next) return null;
  const history = [
    ...(Array.isArray(event?.hold_reason_history) ? event.hold_reason_history : []),
    {
      type: HOLD_NOTES_EDIT_TYPE,
      old_notes: oldNotes,
      new_notes: next,
      changed_by: changedBy || "unknown",
      changed_at: now.toISOString(),
    },
  ];
  return { notes: next, hold_reason_history: history };
}
