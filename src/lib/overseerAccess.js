// STUB (integrator). The shell builder replaces this. Contract: docs/overseer-portal/CONTRACT.md section 1.
export function canSeeOverseerTabs(access) {
  return !!(access && (access.is_overseer || access.is_leadership || access.is_maintenance_member));
}
