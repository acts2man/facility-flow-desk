// Which pay rate the Staff profile shows (StaffDetail.jsx).
//
// Pay moved from the staff row to per-role rows (staff_role_assignment), but
// the backfill left many people with role rows that carry no rate while the
// staff row still does. The profile used to hide the staff-row rate whenever
// ANY role row existed, so those people showed no rate at all, even to the
// pay-rate tier.
//
// Rule: if any role row has a pay_rate, the per-role rates are the record and
// the staff-row rate is not shown. Otherwise the staff-row rate is shown.
// Who may see either is unchanged: the page still gates on canViewPayRates.

/** True when at least one role row carries a pay_rate. */
export function hasRolePayRate(roleAssignments) {
  return (roleAssignments || []).some(
    (ra) => ra && ra.pay_rate != null && ra.pay_rate !== "",
  );
}

/** True when the profile should show the staff-row pay_rate / type / frequency. */
export function showStaffRowPay(roleAssignments) {
  return !hasRolePayRate(roleAssignments);
}
