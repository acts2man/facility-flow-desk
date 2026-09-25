// Bed-lease residents: the private-pay ("Resident's Portion") is collected by
// the leasing care home DIRECTLY, not by Sacramento Senior Care. The billing
// profile stays on the record so history is intact, but SSC must never invoice,
// send, or collect against it.
//
// The trigger is derived from resident.placement_type — NOT facility.facility_type.
// A resident's placement fact is what governs the billing arrangement; a facility
// type flip somewhere else must not silently start invoicing a bed-lease resident.

// A single profile qualifies as an SSC-must-not-bill row.
export function isBedLeasePrivatePayProfile(resident, profile) {
  if (!resident || !profile) return false;
  if (resident.placement_type !== "bed_lease") return false;
  return profile.billing_type === "private_pay";
}

// Does the resident have ANY active private-pay profile that qualifies?
// Used by the resident-level banner (top of Resident Detail, top of Billing tab).
export function hasActiveBedLeasePrivatePay(resident, profiles) {
  if (!resident || resident.placement_type !== "bed_lease") return false;
  if (!Array.isArray(profiles) || profiles.length === 0) return false;
  return profiles.some(
    (p) =>
      p &&
      p.billing_type === "private_pay" &&
      p.status === "active" &&
      p.is_soft_deleted !== true,
  );
}

export const BED_LEASE_PRIVATE_PAY_BANNER_TEXT =
  "Bed lease — facility collects the resident's private-pay portion. Record only. Do not bill or collect.";
