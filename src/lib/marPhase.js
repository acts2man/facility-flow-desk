// MAR phase 1 (owner decision 2026-12-02): paper is the record. Nobody records an administration from the CRM.
//
// MAR_LOG_BUTTONS_ENABLED hides the old "Log" button (desktop) and "Record administration" button (mobile) for EVERY role.
// Turn it back on only in the PR that adds the electronic MAR.
export const MAR_LOG_BUTTONS_ENABLED = false;

/**
 * The Administrator Overseer may ADD and EDIT medications for residents in her own and covered homes (owner decision
 * 2027-01-01, replacing the 2026-12-02 view-only rule). The database enforces the homes (overseer_can_access_resident) and
 * medication_audit keeps who, when and the old values. Deleting a medication stays closed to her, and so does logging a dose
 * (migration 20270104163000).
 */
export const OVERSEER_MAR_EDIT_ENABLED = true;

export function canOverseerEditMar() {
  return OVERSEER_MAR_EDIT_ENABLED === true;
}
