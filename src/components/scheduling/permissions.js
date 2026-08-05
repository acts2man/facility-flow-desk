// Scheduling capability gates, derived from the functional role.
//
// Team lead ("canManage"): may assign/reassign, add lead notes, confirm shifts,
// edit breaks, and lock cells. Admin ("isAdmin"): everything a team lead can do
// PLUS editing a locked cell. Kept aligned with the RolesPermissions matrix
// ("Manage Staff Schedules" / "Publish Schedules").
//
// NOTHING HERE IS A PAY GATE. Every capability below is board work — who is
// working which home on which day. The board carries no rate, gross or net
// (see the CSV export in Scheduling.jsx, and getStaffWithPayRate, which returns
// staff IDs only), so pay visibility is decided elsewhere entirely
// (canViewPayRates / payRateVisibility.js) and is untouched by this file.

export const SCHEDULE_MANAGER_ROLES = new Set([
  'app_manager',
  'executive_director',
  // office_manager ("Operations Supervisor") is a FULL_ACCESS role that carries
  // blanket route access in permissions.js — its omission here was an oversight
  // of the same kind as compliance_manager's, not a decision.
  'office_manager',
  'home_director',
  'home_admin',
  'accounting_manager',
  // compliance_manager is the functional-role key for the "Team Lead" seat
  // (ROLE_LABELS in permissions.js). Team Leads run the scheduling board day to
  // day — assigning caregivers, clearing slots, copying last week — and its
  // absence here rendered /scheduling as "Read-only view." for them. They stay
  // OUT of SCHEDULE_ADMIN_ROLES below: editing a LOCKED cell remains
  // app_manager / executive_director.
  'compliance_manager',
]);

export const SCHEDULE_ADMIN_ROLES = new Set([
  'app_manager',
  'executive_director',
]);

// user.role === 'admin' is the coarse account-level admin (Troy) and always
// counts as a scheduling admin regardless of functional role.
export function schedulingCaps({ functionalRole, user } = {}) {
  const role = functionalRole || null;
  const isAdmin = SCHEDULE_ADMIN_ROLES.has(role) || user?.role === 'admin';
  const canManage = isAdmin || SCHEDULE_MANAGER_ROLES.has(role);
  return { isAdmin, canManage, role };
}
