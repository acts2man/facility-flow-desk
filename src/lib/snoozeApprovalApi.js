// The follow-ups on one resident whose snooze request the signed-in login may decide.
// The database decides (note_snooze_approvals_i_can_decide: an approver role for that follow-up, active, not the
// person who asked, allowed the note's type); this only reads the answer. Rules: src/lib/snoozeLadder.js.
import { supabase } from "@/lib/supabaseClient";

export async function snoozeApprovalsICanDecide(residentId) {
  if (!residentId) return [];
  const { data, error } = await supabase.rpc("note_snooze_approvals_i_can_decide", { p_resident_id: residentId });
  if (error) throw error;
  return (data || []).map((row) => (typeof row === "string" ? row : row?.note_snooze_approvals_i_can_decide)).filter(Boolean);
}
