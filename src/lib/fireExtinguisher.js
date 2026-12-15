/**
 * Fire extinguisher service records (Operations -> Fire Extinguishers on the care-home page).
 *
 * Database twin: supabase/migrations/20261215183500_fire_extinguisher_service.sql.
 *   - FIRE_EXTINGUISHER_ROLES = the role array in public.can_use_fire_extinguisher_records()
 *   - REMINDER_LEAD_DAYS / COMPLETE_BY_DAYS = public.fire_extinguisher_rule()
 * fireExtinguisher.test.js fails if either side drifts. The database decides access; this only decides what is shown.
 */

export const REMINDER_LEAD_DAYS = 60;
export const COMPLETE_BY_DAYS = 14;

/** Primary functional roles that may read and write the records (an active platform admin may too). */
export const FIRE_EXTINGUISHER_ROLES = [
  "app_manager", "executive_director", "office_manager", "compliance_manager", "home_director",
  "accounting_manager", "resident_services_coordinator",
];

/**
 * @param {string|null|undefined} functionalRole the PRIMARY functional role
 * @param {string|null|undefined} platformRole   user_profile.role ("admin" | ...)
 */
export function canViewFireExtinguishers(functionalRole, platformRole) {
  if (functionalRole === "home_overseer") return false; // the database refuses any overseer login
  return platformRole === "admin" || FIRE_EXTINGUISHER_ROLES.includes(functionalRole);
}

/** Only platform admins may delete a record (is_exec() in the delete policy). */
export function canDeleteFireExtinguisher(platformRole) {
  return platformRole === "admin";
}

function dayNumber(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d) / 86400000;
}

/** Whole days from today to the date (negative when past). */
export function daysBetween(todayISO, dateISO) {
  const a = dayNumber(todayISO), b = dayNumber(dateISO);
  return a === null || b === null ? null : b - a;
}

/** The home's current record = the latest expiration on file. */
export function currentRecord(rows = []) {
  return rows.reduce((best, r) =>
    !best || String(r.expiration_date) > String(best.expiration_date) ? r : best, null);
}

/** Add whole days to an ISO date (no time zone involved). */
export function addDays(iso, n) {
  const d = dayNumber(iso);
  if (d === null) return null;
  const t = new Date((d + n) * 86400000);
  const pad = (v) => String(v).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * Status of the home's current expiration.
 * @returns {{ tone: "green"|"amber"|"red"|"grey", label: string, days: number|null, completeBy: string|null }}
 */
export function expirationStatus(row, todayISO) {
  if (!row?.expiration_date) return { tone: "grey", label: "No service on file", days: null, completeBy: null };
  const days = daysBetween(todayISO, row.expiration_date);
  const completeBy = addDays(row.expiration_date, -COMPLETE_BY_DAYS);
  if (days < 0) return { tone: "red", label: `Expired ${-days} day${days === -1 ? "" : "s"} ago`, days, completeBy };
  if (days <= REMINDER_LEAD_DAYS) return { tone: "amber", label: `Expires in ${days} day${days === 1 ? "" : "s"}`, days, completeBy };
  return { tone: "green", label: `Current - expires in ${days} days`, days, completeBy };
}

/** Form check before saving. Returns an error sentence or null. */
export function validateRecord(form) {
  if (!form?.expiration_date) return "Enter the expiration date.";
  if (form.service_date && form.expiration_date < form.service_date) {
    return "The expiration date cannot be before the service date.";
  }
  if ((form.vendor_name || "").length > 200) return "The vendor name is too long (200 characters at most).";
  if ((form.notes || "").length > 2000) return "The notes are too long (2000 characters at most).";
  return null;
}
