// Admin signal for the Help Desk. The app resolves platform admins
// (role === 'admin' / is_admin === true) to the 'app_manager' functional role
// in AuthContext, so app_manager is the canonical admin marker used across the
// codebase (canImpersonate, permissions blanket grants, etc.). We gate the
// support-admin surfaces on the same signal, plus a belt-and-suspenders check
// on the raw platform role.
//
// This is a VIEW capability, so it reads the effective identity from useAuth
// (functionalRole / user). During impersonation the effective role reflects the
// impersonated user, which is the correct behavior — an admin viewing as a
// caregiver should see exactly what that caregiver sees (no admin queue).
import { useAuth } from "@/lib/AuthContext";

export function isSupportAdmin({ functionalRole, user } = {}) {
  return (
    functionalRole === "app_manager" ||
    user?.role === "admin" ||
    user?.is_admin === true
  );
}

export function useSupportAdmin() {
  const { functionalRole, user } = useAuth();
  return isSupportAdmin({ functionalRole, user });
}
