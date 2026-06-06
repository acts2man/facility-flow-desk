/**
 * CANONICAL REFERENCE COPY — NOT DEPLOYED.
 *
 * Deno backend functions in Base44 cannot cross-import from sibling files
 * (the unresolved import crashes the function at boot, surfacing as a 404
 * on every invocation — see PR-3-B follow-up for the diagnostic). Each
 * deployed function must be self-contained.
 *
 * This file is the source pattern: copy these helpers inline into any
 * backend function that needs them. Keep all copies in sync with this
 * canonical version. The first to inline these helpers is
 * base44/functions/triggerCollectionEscalation/entry.ts — additional
 * existing inline copies of the role-lookup body live in
 * checkW9Expiration/entry.ts:71–88 and revealSSN/entry.ts:127–132.
 *
 * Helpers below:
 *
 * getUsersInRole(base44, roleKey)
 *   "All active users holding role X" lookup. Returns the User entity
 *   rows for everyone whose FunctionalAssignment.assigned_role matches
 *   `roleKey`, then filters out deactivated accounts (is_active=false).
 *   Empty-set is a clean return value, not an error: a role with no
 *   active holders (e.g. home_director before Una is added to the CRM)
 *   returns []. Callers use that to decide whether to fall back to email.
 *
 * isFunctionalRole(roleKey)
 *   Returns true when roleKey is a real functional role, false when it's
 *   an external escalation destination (owner, sent_to_legal,
 *   payee_service, etc.) that looks the same in dropdowns but routes
 *   differently. Backed by the FUNCTIONAL_ROLE_KEYS set below.
 */
export async function getUsersInRole(base44: any, roleKey: string): Promise<any[]> {
  if (!roleKey || typeof roleKey !== 'string') return [];

  const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({
    assigned_role: roleKey,
  }).catch(() => []);

  const emails = Array.from(new Set(
    (assignments || []).map((a: any) => a?.user_email).filter(Boolean),
  ));
  if (emails.length === 0) return [];

  const users = await base44.asServiceRole.entities.User.filter({
    email: { $in: emails },
    is_active: true,
  }).catch(() => []);

  return users || [];
}

/**
 * Canonical functional role keys (mirror of src/lib/permissions.js role registry).
 * Used to distinguish real roles from external escalation destinations like
 * "owner" / "sent_to_legal" / "payee_service" which are routing labels, not roles.
 */
export const FUNCTIONAL_ROLE_KEYS = new Set([
  'caregiver',
  'home_admin',
  'home_director',
  'accounting_manager',
  'resident_services_coordinator',
  'executive_director',
  'office_manager',
  'compliance_manager',
  'app_manager',
  'it_department',
  'placement_agent',
]);

export function isFunctionalRole(roleKey: string): boolean {
  return typeof roleKey === 'string' && FUNCTIONAL_ROLE_KEYS.has(roleKey);
}
