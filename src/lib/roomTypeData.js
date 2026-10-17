// Room type — data layer. The ONLY write path for the Vacancy Tracker's
// "Change type" button is public.set_room_type(), which checks the role
// (public.can_change_room_type(), 42501 otherwise), limits the value to
// private / shared_male / shared_female, requires a reason, requires
// p_acknowledge_mismatch when the new type contradicts a current resident, and
// writes one audit_log row. Pure helpers live in src/lib/roomType.js.
import { supabase } from "@/lib/supabaseClient";

export async function setRoomType({ roomId, newType, reason, acknowledgeMismatch = false }) {
  const { data, error } = await supabase.rpc("set_room_type", {
    p_room_id: roomId,
    p_new_type: newType,
    p_reason: reason,
    p_acknowledge_mismatch: !!acknowledgeMismatch,
  });
  if (error) {
    if (error.code === "42501") throw new Error("You don't have permission to change a room's type.");
    throw new Error(error.message || "Could not change the room type.");
  }
  return data;
}
