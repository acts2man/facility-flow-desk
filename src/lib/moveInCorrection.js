// Correcting a move-in date from the Activate Resident wizard: pure rules.
//
// The wizard's Move-In Date comes from the active assignment's start_date. The
// only way to change it before activation is the database function
// correct_move_in_before_activation(), which moves assignment.start_date and
// resident.move_in_date together and refuses once billing exists, for a
// resident with more than one assignment, or when the bed is still someone
// else's on the new date. The database decides; these helpers only shape what
// the screen sends and shows.

export const MOVE_IN_RPC = "correct_move_in_before_activation";

/**
 * True when the typed date is a real YYYY-MM-DD and would change something:
 * it differs from the assignment's date, or the resident record has drifted
 * to a different date (then saving re-syncs the two).
 */
export function canSubmitMoveInCorrection(newDate, assignmentDate, residentDate) {
  if (typeof newDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return false;
  if (newDate !== assignmentDate) return true;
  return residentDate !== undefined && (residentDate || null) !== newDate;
}

/**
 * Wizard draft dates that were seeded from the old move-in date and should
 * follow the correction. Returns only the keys to change ({} when none).
 */
export function draftDatesAfterMoveInCorrection(draft, oldDate, newDate) {
  const out = {};
  for (const key of ["billing_start_date", "resident_portion_billing_start_date"]) {
    if (draft?.[key] && draft[key] === oldDate) out[key] = newDate;
  }
  return out;
}

/** A plain sentence for any failure (RPC refusal, permission error, network). */
export function explainMoveInCorrectionError(err) {
  if (!err) return "The move-in date could not be changed.";
  if (err.code === "42501") return "You do not have access to correct a move-in date.";
  const msg = typeof err === "string" ? err : err.message;
  return msg || "The move-in date could not be changed.";
}

/** The note shown under a resident-profile move-in edit (the assignment is not changed there). */
export const PROFILE_EDIT_MOVE_IN_NOTE =
  "This changes the resident record only. The bed assignment's start date, which the Activate Resident wizard, billing start and recoup timing use, stays as it is. Before activation, correct the date in the Activate Resident wizard instead. After activation, ask accounting.";
