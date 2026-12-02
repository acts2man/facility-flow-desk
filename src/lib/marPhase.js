// MAR phase 1 (owner decision 2026-12-02): paper is the record. Until the medication tables are locked by their own
// migration (PR C) and the foundation work lands, nobody records an administration from the CRM and the Administrator
// Overseer can only LOOK at the MAR tab: no Add, no Edit, no Log, on the desktop tab or the mobile tab.
//
// MAR_LOG_BUTTONS_ENABLED hides the old "Log" button (desktop) and "Record administration" button (mobile) for EVERY role.
// Turn it back on only in the PR that locks the tables and adds the new MAR foundation.
export const MAR_LOG_BUTTONS_ENABLED = false;

/** The overseer's MAR tab is view-only in phase 1. A single place to flip it when PR C is live. */
export const OVERSEER_MAR_EDIT_ENABLED = false;

export function canOverseerEditMar() {
  return OVERSEER_MAR_EDIT_ENABLED === true;
}
