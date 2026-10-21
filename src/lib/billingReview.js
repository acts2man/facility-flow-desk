// "Needs billing review" — the grey box on the Vacancy Tracker.
//
// A placed resident (active assignment) in a MAIN home needs billing review
// when BOTH hold:
//   1. they have NO billing_profile with status === 'active' (status only —
//      billing_active, end_date and soft-delete are deliberately NOT checked;
//      owner decision 2026-10-21), AND
//   2. they have at least one ENDED recuperative profile, OR no profile at all.
//
// An ended recuperative plus an active profile of any kind (e.g. MasterCare
// Long-Term) is NOT review. A resident whose only profiles are inactive /
// ended non-recuperative ones is NOT review either (neither condition 2 arm).
//
// Display only: this never feeds Occupied / Vacant / Occupancy %, invoices or
// billing. The residents still count as Occupied.

import { isMCRecup } from "@/lib/payerCanonical";

export const BILLING_REVIEW_REASONS = {
  recup_ended: "Recup Ended",
  no_profile: "No Billing Profile",
};

// Recuperative by any of the stored shapes: billing_type (what the database's
// recuperative_stop_date / autostop use), the canonical payer alias, or the
// two legacy payer_type strings the board already matches.
export function isRecuperativeProfile(profile, aliasMap = {}) {
  if (!profile) return false;
  return (
    profile.billing_type === "recuperative" ||
    profile.payer_type === "MasterCare_Recoup" ||
    profile.payer_type === "MasterCare_Recuperative" ||
    isMCRecup(aliasMap[profile.payer_alias_id])
  );
}

/**
 * The review reason for one resident from their profiles, or null.
 * @returns {"recup_ended" | "no_profile" | null}
 */
export function billingReviewReason(profiles = [], aliasMap = {}) {
  if (profiles.some((p) => p.status === "active")) return null;
  if (profiles.some((p) => p.status === "ended" && isRecuperativeProfile(p, aliasMap))) return "recup_ended";
  if (profiles.length === 0) return "no_profile";
  return null;
}

/**
 * Review reason per resident id, for the given resident ids (the placed
 * residents of the homes in scope). Residents without a reason are omitted.
 * @returns {Map<string, "recup_ended" | "no_profile">}
 */
export function buildBillingReviewMap(residentIds, billingProfiles = [], aliasMap = {}) {
  const byResident = new Map();
  for (const p of billingProfiles) {
    if (!p.resident_id) continue;
    if (!byResident.has(p.resident_id)) byResident.set(p.resident_id, []);
    byResident.get(p.resident_id).push(p);
  }
  const out = new Map();
  for (const id of residentIds) {
    if (!id) continue;
    const reason = billingReviewReason(byResident.get(id) || [], aliasMap);
    if (reason) out.set(id, reason);
  }
  return out;
}
