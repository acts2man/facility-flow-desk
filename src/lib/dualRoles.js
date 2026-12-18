// Dual-role holders (owner decision 2026-12-18): a person who is half one job and half another holds the second
// role IN FULL, as if it were primary - separate from an `additional_roles` backup tag, which keeps its old meaning.
// The list lives in the database (public.functional_dual_role, changed only by a migration) and the signed-in
// login's own answer comes from public.my_dual_roles(). This module mirrors it into a process-wide value that the
// primary-role gates below consult, set synchronously by AuthContext in render (same pattern as payRateVisibility.js).
// It imports nothing (permissions.js and threadAccess.js import it; the cycle lint).
//
// "View as" another person clears it (the impersonated person's own dual roles are not loaded), so a preview shows
// only the primary role.
let _dual = [];

/** Set by AuthContext. Pass the effective login's dual roles, or [] while viewing as someone else. */
export function setDualRoles(roles) {
  _dual = Array.isArray(roles) ? roles.filter(Boolean) : [];
}

/** The dual roles of the current effective login (a fresh copy). */
export function getDualRoles() {
  return [..._dual];
}

/** True when `functionalRole` (primary) OR a dual role is in `allowed` (a Set or array). */
export function heldInFull(functionalRole, allowed) {
  const has = allowed instanceof Set ? (r) => allowed.has(r) : (r) => allowed.includes(r);
  return has(functionalRole) || _dual.some(has);
}

/** True when the current login holds `role` as a dual role. */
export function holdsDualRole(role) {
  return _dual.includes(role);
}
