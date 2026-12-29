// The overseer's way to save a resident's pharmacy (migration 20261229190700_overseer_resident_pharmacy.sql).
// An Administrator Overseer cannot write the resident row directly (row security), so her save goes through
// overseer_set_resident_pharmacy(), which writes only the six pharmacy columns for a resident in her own homes.
import { supabase } from "@/lib/supabaseClient";
import { OTHER_CHOICE, NO_CHOICE } from "@/lib/pharmacy";

export async function overseerSetResidentPharmacy(residentId, choice, other) {
  const o = other || {};
  const isOther = choice === OTHER_CHOICE;
  const { data, error } = await supabase.rpc("overseer_set_resident_pharmacy", {
    p_resident_id: residentId,
    p_pharmacy_id: !isOther && choice !== NO_CHOICE ? choice : null,
    p_other_name: isOther ? o.name ?? null : null,
    p_other_address: isOther ? o.address ?? null : null,
    p_other_phone: isOther ? o.phone ?? null : null,
    p_other_fax: isOther ? o.fax ?? null : null,
    p_other_email: isOther ? o.email ?? null : null,
  });
  if (error) throw error;
  if (!data || data.ok !== true) throw new Error(data?.error || "The pharmacy was not saved.");
  return data;
}
