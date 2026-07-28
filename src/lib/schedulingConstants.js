// ============================================================================
// Scheduling — shared constants (single source of truth).
//
// MAX_SLOTS is the ceiling on how many caregivers may be assigned to one home
// on one day (one schedule_assignment row per slot). The DB constraint
// schedule_assignment.chk_slot allows slot 1..10; the UI intentionally caps at
// 8 (up to eight caregivers per home per day). This is the ONE place the number
// lives — import it everywhere, never re-declare a literal 4/8, so the row
// renderer, the slot allocator, "Copy last week", Export CSV and the keyboard
// paste bounds can never drift out of step.
// ============================================================================
export const MAX_SLOTS = 8;
