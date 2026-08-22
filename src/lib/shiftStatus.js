// ============================================================================
// schedule_assignment.status — the recorded answer to "is this shift real?"
//
// THE RECURRING BUG CLASS. A screen that INFERS a state from missing data
// instead of READING the recorded one is how this codebase keeps producing
// phantom work: the phantom "215 no-call no-shows" (PR #610), the four days
// /timesheets chased a caregiver for (PR #656), and now 249 shifts that
// /scheduling reports as double-booked, link-less and non-standard. In every
// case the recorded answer was sitting on the row and nothing read it.
//
// schedule_assignment.status IS that recorded answer. Read it. Never infer it.
//
// This module is the SINGLE source of truth for the cancelled predicate, shared
// by /timesheets (PR #656) and /scheduling. Pure — no I/O, no React, no client
// import — so both a data module and a detection module can depend on it.
//
// READ ONLY. Nothing here writes status, and nothing here changes how a shift
// comes to be cancelled.
// ============================================================================

// Production holds exactly one spelling ('cancelled'). Both are accepted anyway:
// the extra string costs nothing, and mis-reading one costs a caregiver being
// chased for a day they do not owe, or a home reading covered when it is empty.
export const CANCELLED_SHIFT_STATUSES = new Set(['cancelled', 'canceled']);

/**
 * True when a schedule_assignment row is cancelled.
 *
 * Accepts the row or the bare status string. null/undefined/unreadable is NOT
 * cancelled — unknown must never be asserted as closed, because that would
 * silently drop a real shift out of every detector on the board.
 */
export function isCancelledShift(shiftOrStatus) {
  if (!shiftOrStatus) return false;
  const raw = typeof shiftOrStatus === 'string' ? shiftOrStatus : shiftOrStatus.status;
  if (typeof raw !== 'string') return false;
  return CANCELLED_SHIFT_STATUSES.has(raw.trim().toLowerCase());
}
