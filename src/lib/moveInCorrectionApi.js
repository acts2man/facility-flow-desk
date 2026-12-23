// The one call site of correct_move_in_before_activation(). Runs the dry run
// first, so a refusal is shown before anything is written, then the real run.
import { supabase } from "@/lib/supabaseClient";
import { MOVE_IN_RPC } from "@/lib/moveInCorrection";

async function call(residentId, newDate, reason, dryRun) {
  const { data, error } = await supabase.rpc(MOVE_IN_RPC, {
    p_resident_id: residentId,
    p_new_date: newDate,
    p_reason: reason || null,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || "The move-in date could not be changed.");
  return data;
}

export async function correctMoveInBeforeActivation({ residentId, newDate, reason }) {
  await call(residentId, newDate, reason, true);
  return call(residentId, newDate, reason, false);
}
