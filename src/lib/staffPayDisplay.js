// Which pay rate the Staff profile shows (StaffDetail.jsx).
//
// RULE (owner decision, 2026-11-04): one DEFAULT pay rate per person, stored
// on the staff row (staff.pay_rate / pay_rate_type), applies at every home. A
// role row (staff_role_assignment) MAY carry a different rate for that one
// home; a role row with no rate "uses the default". The payout functions
// resolve it in exactly that order (home rate, then default, else no rate) in
// public.payout_rate_at_home(); this file only decides what the profile shows,
// it never resolves a rate for paying.
//
// So the default always shows, and each home row says either "uses default"
// or its own rate. Who may see either is unchanged: the page still gates on
// canViewPayRates.

const hasRate = (v) => v != null && v !== "";

/** True when at least one role row carries its own (home-specific) rate. */
export function hasRolePayRate(roleAssignments) {
  return (roleAssignments || []).some((ra) => ra && hasRate(ra.pay_rate));
}

/**
 * True when the profile should show the staff-row pay (the default). Always,
 * now that the staff row IS the default; kept as a function so the one caller
 * reads the same as before.
 */
export function showStaffRowPay() {
  return true;
}

/** "$160 / daily", or null when no rate is set. */
export function formatRate(rate, type) {
  if (!hasRate(rate)) return null;
  return `$${Number(rate).toLocaleString()} / ${type || "—"}`;
}

/**
 * What a home row says about pay: its own rate ("Different rate here"), or
 * that it uses the default, or that there is no rate at all for this home.
 */
export function homeRateLabel(roleAssignment, staff) {
  const own = formatRate(roleAssignment?.pay_rate, roleAssignment?.pay_rate_type);
  if (own) return { kind: "override", text: `Different rate here: ${own}` };
  if (hasRate(staff?.pay_rate)) return { kind: "default", text: "Uses default rate" };
  return { kind: "missing", text: "No pay rate" };
}
