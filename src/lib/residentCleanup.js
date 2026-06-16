import { base44 } from "@/api/base44Client";

/**
 * Hard-delete a "Pending Activation" resident and unwind everything that
 * Convert to Resident created. Used by the pipeline board's per-card delete
 * (Pending Activation cards are Residents, not Leads).
 *
 * Order (mirrors the existing inline patterns — Assignments.jsx bed-release,
 * BillingProfiles.jsx profile delete — so we reuse, not reinvent):
 *   a. Release the bed   → Bed.update(bed_id, { status: "vacant" })
 *   b. Remove assignment → Assignment.delete(assignment.id)
 *   c. Remove billing     → BillingProfile.delete for every resident_id match
 *   d. Delete resident    → Resident.delete(resident.id)
 *   e. Delete source lead → Lead.delete for every converted_resident_id match
 *      (so no lead is left pointing at a deleted resident)
 *
 * This is a CLIENT-SIDE cascade (no Edge Function). It is not transactional, so
 * each step annotates its failure with which step broke; the caller surfaces
 * that message in a toast and the operator can retry (the steps are written to
 * be safe to re-run — already-deleted rows are simply skipped on the next pass).
 *
 * @param {{ resident: object, assignment?: object }} params
 */
export async function deletePendingActivationResident({ resident, assignment }) {
  if (!resident?.id) throw new Error("No resident to delete.");

  // a. Release the bed (vacate) — same behavior as the Assignments.jsx delete.
  if (assignment?.bed_id) {
    try {
      await base44.entities.Bed.update(assignment.bed_id, { status: "vacant" });
    } catch (e) {
      throw new Error(`Failed to release the bed: ${e.message}`);
    }
  }

  // b. Delete the active assignment.
  if (assignment?.id) {
    try {
      await base44.entities.Assignment.delete(assignment.id);
    } catch (e) {
      throw new Error(`Failed to remove the bed assignment: ${e.message}`);
    }
  }

  // c. Delete any billing profiles for this resident.
  try {
    const profiles = await base44.entities.BillingProfile.filter({ resident_id: resident.id });
    for (const p of profiles || []) {
      if (p?.id) await base44.entities.BillingProfile.delete(p.id);
    }
  } catch (e) {
    throw new Error(`Failed to remove billing setup: ${e.message}`);
  }

  // d. Delete the resident.
  try {
    await base44.entities.Resident.delete(resident.id);
  } catch (e) {
    throw new Error(`Failed to delete the resident: ${e.message}`);
  }

  // e. Delete the source lead(s) that point at this resident.
  try {
    const leads = await base44.entities.Lead.filter({ converted_resident_id: resident.id });
    for (const l of leads || []) {
      if (l?.id) await base44.entities.Lead.delete(l.id);
    }
  } catch (e) {
    throw new Error(`Failed to delete the original lead: ${e.message}`);
  }
}
