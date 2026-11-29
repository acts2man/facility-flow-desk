// Who may ADD / CHANGE a billing contact in the directory. A client MIRROR of the database rule, used only to decide what
// to SHOW. The database decides what is ALLOWED.
//
// The rule (public.can_use_billing_money_tables(), the write gate on billing_contact once PR #1209 is merged) is true for an
// active login that:
//   * passes has_finance_access(): platform role 'admin', the accounting department, or a current finance_access_grant; OR
//   * has the primary functional role app_manager / executive_director / office_manager; OR
//   * holds accounting_manager or resident_services_coordinator as the primary OR an additional role; OR
//   * holds a 'Finance' or 'Bank Activity…' tab grant.
// It is false for a Team Lead (compliance_manager), placement agent, Home Director, caregiver, IT and a Home Admin.
//
// WHAT THIS MIRROR CANNOT SEE: finance_access_grant (a temporary grant) is a table the client does not load. A login that
// has money access ONLY through such a grant is treated as "cannot write" here, so they simply do not see the checkbox. That
// is the safe direction: hiding a convenience never grants anything. The opposite mistake (showing the checkbox to someone
// the database refuses) is caught by resolveContactForProfile(), which saves the profile anyway.
//
// Pass the REAL login's values (actualUser / actualFunctionalRole / actualAdditionalRoles), not the "view as" values: the
// database session is always the real login, so that is who the write is checked against.
//
// `billingContactWriteAccess.test.js` fails if these lists drift from the migration text.

/** Primary functional roles that pass on their own. */
export const MONEY_PRIMARY_ROLES = ["app_manager", "executive_director", "office_manager"];
/** Roles that pass as the primary role OR as an additional role. */
export const MONEY_ANY_ROLES = ["accounting_manager", "resident_services_coordinator"];
/** Tab grants that open the finance and bank pages. 'Bank Activity' is matched as a prefix, like `tok like 'Bank Activity%'`. */
export const MONEY_TAB_EXACT = "Finance";
export const MONEY_TAB_PREFIX = "Bank Activity";

const asArray = (v) => (Array.isArray(v) ? v : []);

/**
 * @param {object} seat
 * @param {string|null} [seat.functionalRole]   primary functional role (real login)
 * @param {string|null} [seat.platformRole]     user_profile.role ("admin" | "user")
 * @param {string[]}    [seat.additionalRoles]  functional_assignment.additional_roles
 * @param {string[]}    [seat.tabAccess]        user_profile.tab_access
 * @param {string[]}    [seat.departments]      user_profile.departments
 * @param {string|null} [seat.department]       user_profile.department (older single value)
 */
export function canWriteBillingContacts({
  functionalRole = null,
  platformRole = null,
  additionalRoles = [],
  tabAccess = [],
  departments = [],
  department = null,
} = {}) {
  if (platformRole === "admin") return true;
  if (department === "accounting" || asArray(departments).includes("accounting")) return true;
  if (MONEY_PRIMARY_ROLES.includes(functionalRole)) return true;
  if (MONEY_ANY_ROLES.includes(functionalRole)) return true;
  if (asArray(additionalRoles).some((r) => MONEY_ANY_ROLES.includes(r))) return true;
  return asArray(tabAccess).some(
    (t) => t === MONEY_TAB_EXACT || (typeof t === "string" && t.startsWith(MONEY_TAB_PREFIX)),
  );
}
