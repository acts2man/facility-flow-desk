/**
 * Department Email Configuration
 * Maps departments to public sending addresses and receiving (reply-to) addresses.
 *
 * Field semantics — internal vs external identity:
 *   department_key  — internal identifier used in code (e.g. "placement").
 *   department_label— internal CRM label used in UI surfaces (sidebar, badges,
 *                     thread header, dropdowns inside the CRM). NEVER user
 *                     `display_name` for these — that's the public-facing name.
 *   department_name — legacy alias for department_label, kept for backwards
 *                     compatibility with older callers.
 *   public_email    — outbound From address.
 *   display_name    — outbound From display name (what recipients see).
 *   reply_to_email  — Reply-To header on outbound emails.
 *   inbox_email     — inbound address for routing replies into the team inbox.
 *
 * For `placement`, the external identity is "Senior Advisors" while the
 * internal CRM label remains "Placement".
 */

export const DEPARTMENT_EMAIL_CONFIG = {
  billing: {
    public_email: "billing@sacseniorcarecrm.com",
    reply_to_email: "billing@inbox.sacseniorcarecrm.com",
    inbox_email: "billing@inbox.sacseniorcarecrm.com",
    department_name: "Billing",
    display_name: "Billing Department",
  },
  admissions: {
    public_email: "admissions@sacseniorcarecrm.com",
    reply_to_email: "admissions@inbox.sacseniorcarecrm.com",
    inbox_email: "admissions@inbox.sacseniorcarecrm.com",
    department_name: "Admissions",
    display_name: "Admissions Department",
  },
  support: {
    public_email: "support@sacseniorcarecrm.com",
    reply_to_email: "support@inbox.sacseniorcarecrm.com",
    inbox_email: "support@inbox.sacseniorcarecrm.com",
    department_name: "Support",
    display_name: "Support Department",
  },
  placement: {
    // External identity is "Senior Advisors" / senioradvisors@inbox.…
    // Internal CRM label is still "Placement" (department_label).
    public_email: "senioradvisors@inbox.sacseniorcarecrm.com",
    reply_to_email: "senioradvisors@inbox.sacseniorcarecrm.com",
    inbox_email: "senioradvisors@inbox.sacseniorcarecrm.com",
    // Legacy address still routed to placement inbound — see processInboundEmail.
    legacy_inbox_emails: ["placement@inbox.sacseniorcarecrm.com"],
    department_label: "Placement",
    department_name: "Placement",
    display_name: "Senior Advisors",
  },
  records: {
    public_email: "records@sacseniorcarecrm.com",
    reply_to_email: "records@inbox.sacseniorcarecrm.com",
    inbox_email: "records@inbox.sacseniorcarecrm.com",
    department_name: "Records",
    display_name: "Records Department",
  },
  accounting: {
    public_email: "accounting@inbox.sacseniorcarecrm.com",
    reply_to_email: "accounting@inbox.sacseniorcarecrm.com",
    inbox_email: "accounting@inbox.sacseniorcarecrm.com",
    department_name: "Accounting",
    display_name: "Accounting Department",
  },
  management: {
    public_email: "management@sacseniorcarecrm.com",
    reply_to_email: "management@inbox.sacseniorcarecrm.com",
    inbox_email: "management@inbox.sacseniorcarecrm.com",
    department_name: "Management",
    display_name: "Management",
  },
  resident_services: {
    public_email: "residentservices@inbox.sacseniorcarecrm.com",
    reply_to_email: "residentservices@inbox.sacseniorcarecrm.com",
    inbox_email: "residentservices@inbox.sacseniorcarecrm.com",
    department_name: "Resident Services",
    display_name: "Resident Services",
  },
  admin: {
    public_email: "admin@sacseniorcarecrm.com",
    reply_to_email: "admin@inbox.sacseniorcarecrm.com",
    inbox_email: "admin@inbox.sacseniorcarecrm.com",
    department_name: "Admin",
    display_name: "Admin",
  },
};

/**
 * Get email configuration for a department
 * @param {string} departmentKey - e.g., "billing", "admissions"
 * @returns {object|null} Configuration object or null if department not found
 */
export function getDepartmentEmailConfig(departmentKey) {
  return DEPARTMENT_EMAIL_CONFIG[departmentKey] || null;
}

/**
 * Get public email for a department
 * @param {string} departmentKey
 * @returns {string|null}
 */
export function getDepartmentPublicEmail(departmentKey) {
  const config = getDepartmentEmailConfig(departmentKey);
  return config ? config.public_email : null;
}

/**
 * Get reply-to email for a department
 * @param {string} departmentKey
 * @returns {string|null}
 */
export function getDepartmentReplyToEmail(departmentKey) {
  const config = getDepartmentEmailConfig(departmentKey);
  return config ? config.reply_to_email : null;
}

/**
 * Get all configured department keys
 * @returns {string[]}
 */
export function getConfiguredDepartmentKeys() {
  return Object.keys(DEPARTMENT_EMAIL_CONFIG);
}

/**
 * Internal CRM label for a department. Use this for any in-CRM surface
 * (sidebar, dropdowns, badges, thread header). Never falls back to
 * `display_name` — that is the public-facing brand and may differ.
 */
export function getInternalDepartmentLabel(departmentKey) {
  const config = getDepartmentEmailConfig(departmentKey);
  if (!config) return departmentKey ? departmentKey.replace(/_/g, " ") : "";
  return config.department_label || config.department_name || departmentKey;
}