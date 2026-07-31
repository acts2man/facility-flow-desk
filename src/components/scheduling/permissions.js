// Scheduling capability gates, derived from the functional role.
//
// Team lead ("canManage"): may assign/reassign, add lead notes, confirm shifts,
// edit breaks, and lock cells. Admin ("isAdmin"): everything a team lead can do
// PLUS editing a locked cell. Kept aligned with the RolesPermissions matrix
// ("Manage Staff Schedules" / "Publish Schedules").

export const SCHEDULE_MANAGER_ROLES = new Set([
  'app_manager',
  'executive_director',
  'home_director',
  'home_admin',
  'accounting_manager',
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
