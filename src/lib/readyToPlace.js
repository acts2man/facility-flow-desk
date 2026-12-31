// Owner idea 2026-12-28 (from an agent): the lead card lights up green once the placement is approved and the lead
// can move to Placed. A MasterCare Long-Term lead also needs "Wrap approved" recorded (the approved SBA is checked by
// the Placed move itself, see stageMoveRules.js). Display only: it never moves a lead.
const FINISHED = new Set(["placed", "closed_lost"]);

export function readyToPlace(lead, { isMcLt = false, mcLtTrack = null } = {}) {
  if (!lead || lead.approval_status !== "approved" || FINISHED.has(lead.status)) return false;
  if (isMcLt) return !!mcLtTrack?.wrap_approved_at;
  return true;
}
