// Billing-profile reads for pages EVERY seat can open -- the pure rules.
// The call itself lives in billingProfileOperationalApi.js, so a test can
// import this contract without pulling in the Supabase client (which needs
// a browser `window`). Same split as mcLongTermTrack.js / ...Api.js.
//
// Dashboard.jsx and SystemHealth.jsx read billing profiles to raise two alerts:
// the recuperative-day alert and "active assignment, no active billing
// profile". Dashboard's read is unconditional for every seat -- its useQuery
// sits above `if (RoleDashboard) return <RoleDashboard/>` and a React hook
// cannot be conditional -- so a caregiver whose only route is `/` fires it too.
//
// Those two alerts need eight fields. The base table has seventy, including
// rate_amount, payer_email, billing_contact_phone, the rate-exception approver
// and notes, and LOA document URLs. Reading the base table to compute an alert
// shipped all of that to every browser.
//
// So both pages read public.billing_profile_operational, a view holding only
// the eight. The base table's SELECT is gated on can_read_billing_data()
// (migration 20261123034500). Pages that genuinely need a rate -- Revenue,
// BillingProfileSection, ChangePayerDialog, the finance dashboards -- keep
// reading BillingProfile and are unaffected: every seat that can open them
// passes the gate.
//
// THE KEY IS NESTED under the shared ["all-billing-profiles"], the same
// convention vacancyTrackerData.js uses and for the same two reasons: other
// pages fill the bare key with full rows, so sharing it would let whichever
// loaded first decide what these pages see; and React Query invalidates by
// prefix, so every existing `invalidateQueries({ queryKey:
// ["all-billing-profiles"] })` after a billing save still refreshes this.
export const BILLING_PROFILE_OPERATIONAL_KEY = ["all-billing-profiles", "operational"];

// The view's columns. Kept here so a test can hold the migration and the
// client to the same contract -- adding a field to one without the other is
// the failure this pins.
export const BILLING_PROFILE_OPERATIONAL_FIELDS = [
  "id",
  "resident_id",
  "status",
  "billing_active",
  "billing_type",
  "start_date",
  "recoup_start_date",
  "recoup_override",
  "is_soft_deleted",
];
