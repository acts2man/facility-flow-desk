// The only call site for the limited billing-profile view. Rules and the
// query key live in billingProfileOperational.js; this file just reads.
//
// The fallback is for the deploy window only: see isMissingRelationError there
// for why it exists. It is self-healing rather than permanent -- once the
// migration lands the view exists and the first branch is taken, and the base
// table is gated from then on, so a non-writing seat would get [] rather than
// a throw. Either way the page renders.
import { base44 } from "@/api/base44Client";
import { isMissingRelationError } from "@/lib/billingProfileOperational";

export async function fetchOperationalBillingProfiles() {
  try {
    return await base44.entities.BillingProfileOperational.list();
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    // Pre-migration only. Not a silent downgrade: these are the same rows
    // these pages have always read, and the condition clears itself.
    return base44.entities.BillingProfile.list();
  }
}
