// ============================================================================
// Timecard Approval — who may approve, and which homes they see.
//
// THE PROBLEM THIS SOLVES
// /timecard-approval used to sit behind PayrollAccessGuard, i.e. canViewPayRates
// (App Manager / Executive Director / Office Manager). That funnelled every
// approval in the company through three seats, while the people who actually
// know whether a caregiver worked a shift — the Home Director of that home —
// were locked out.
//
// THE TWO CONCEPTS ARE SEPARATE, AND MUST STAY SEPARATE
//   • APPROVING a timecard  — "did this person work this shift?"  Floor
//     knowledge. Home-scoped management holds it.
//   • SEEING PAY            — rate, gross, daily amount, totals. STRICTLY the
//     canViewPayRates tier (permissions.js). Unchanged by this module.
//
// Approving does not require seeing a rate, so this file grants the first
// WITHOUT touching the second. canViewPayRates is imported, never redefined, and
// never widened here; the page reads `canSeePay` off this hook to decide whether
// any money-bearing control renders at all, and payRateVisibility.js keeps
// stripping the columns at fetch time regardless of what the UI does.
//
// HOME SCOPE
// A Home Director / Team Lead sees ONLY their own homes' cards, resolved from
// user_facility_access. NOTE they are not FACILITY_SCOPED_ROLES members, so
// AuthContext's allowedFacilityIds reports "all homes" for them — exactly as
// attendanceAlertsData.js and Unavailability.jsx already found. We therefore read
// user_facility_access directly here rather than trusting allowedFacilityIds.
//
// The scope is applied to the QUERY (loadPendingApprovals takes facilityIds) as
// well as to the rendered rows, so another home's card is never fetched into the
// browser in the first place — not merely hidden after arrival.
//
// This module is deliberately PURE — no React, no Supabase — so the policy is
// unit-testable on its own. The hook that resolves a live viewer's homes lives
// next door in useTimecardApprovalScope.js.
// ============================================================================
import { canViewPayRates } from "@/lib/permissions";

// Roles that may open /timecard-approval and approve/reject a card.
//
// Deliberately WIDER than canViewPayRates, and deliberately NOT a payroll
// concept: home_director and compliance_manager ("Team Lead") are floor
// management. They are home-scoped (see ALL_HOMES_ROLES) and get no pay data.
// Everyone else — caregiver, home_admin, placement_agent, accounting_manager,
// resident_services_coordinator, it_department — is excluded.
export const TIMECARD_APPROVER_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
  "home_director",
  "compliance_manager",
]);

// Roles whose approval queue spans EVERY home. This is exactly the pay-rate
// tier — an invariant asserted in the tests: nobody may see all homes without
// also holding canViewPayRates, so widening this set can never accidentally
// hand a facility-scoped seat the whole company's cards.
const ALL_HOMES_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
]);

/** True when the role may open the Timecard Approval queue and act on a card. */
export function canApproveTimecards(functionalRole) {
  return TIMECARD_APPROVER_ROLES.has(functionalRole);
}

/** True when the role's queue covers every home (false = own homes only). */
export function seesAllHomesTimecards(functionalRole) {
  return ALL_HOMES_ROLES.has(functionalRole);
}

/**
 * True when the viewer may see a RATE, a GROSS or a NET on this page.
 *
 * A thin, intentional alias of canViewPayRates so the call site reads as a
 * pay-visibility decision rather than a role list — the predicate itself stays
 * the single source of truth in permissions.js.
 *
 * NOTE this no longer gates the payroll adjustment dialog. An adjustment AMOUNT
 * is an expense against a worker (a Lyft ride, a TB test), not a wage, and is
 * governed by canCreatePayrollAdjustment — a deliberately WIDER tier that
 * includes the home-scoped floor management who incur those expenses. Nothing
 * on this page currently renders a rate/gross/net, so this predicate has no live
 * call site; it is kept as the named home for the concept, so that anything
 * money-bearing added here is gated on pay visibility rather than on "can reach
 * this page".
 */
export function canSeeTimecardPay(functionalRole) {
  return canViewPayRates(functionalRole);
}

/**
 * Restrict a list of approval rows to a viewer's homes.
 *
 * `allowedFacilityIds === null` means unrestricted (the all-homes tier). An
 * ARRAY — including an empty one — means "only these homes"; a row with no
 * facilityId is dropped, because a card we cannot attribute to a home is a card
 * a home-scoped reviewer has no standing over.
 *
 * Pure, so the scoping rule is unit-testable without React or Supabase. It is a
 * belt-and-braces second pass: the query is already scoped.
 */
export function scopeRowsToHomes(rows, allowedFacilityIds) {
  if (!Array.isArray(allowedFacilityIds)) return rows || [];
  const set = new Set(allowedFacilityIds);
  return (rows || []).filter((r) => r?.facilityId && set.has(r.facilityId));
}
