// The only call site for the limited billing-profile view. Rules and the
// query key live in billingProfileOperational.js; this file just reads.
import { base44 } from "@/api/base44Client";

export const fetchOperationalBillingProfiles = () =>
  base44.entities.BillingProfileOperational.list();
