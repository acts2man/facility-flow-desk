/**
 * Department tasks — hand a task to a department, not a named person.
 *
 * A department task is NOT an unassigned queue. At creation it resolves to the
 * department's DEFAULT ASSIGNEE and from that moment is an ordinary assigned
 * task: countable, due-dateable, late when late. task.department records that
 * it arrived through a department so the routing stays visible later.
 *
 * WHERE THE DEFAULTS LIVE
 * -----------------------
 * app_config, one key per department, value = the seat-holder's EMAIL —
 * the same convention as collections_task_assignees /
 * delivery_queue_task_assignees. Resolved to an active user_profile at the
 * moment the task is created. Changing who holds a seat is a data change on
 * Admin Users → Task routing; nothing here names a person.
 *
 *   resident_services -> the RSC              (task_department_default_resident_services)
 *   accounting        -> the Accountant       (task_department_default_accounting)
 *   office            -> the Office Assistant (task_department_default_office)
 *
 * THE EMPTY CASE
 * --------------
 * Same rule as Error Found routing (src/lib/taskErrorFound.js): a department
 * with no configured, active default is never dropped silently. The task goes
 * to the platform owner (OPERATIONS_FALLBACK_ROLE), a routing_warning event is
 * written, the creator is told, and System Health shows the gap until it is
 * fixed (departmentRoutingHealth).
 *
 * Only Operations (the operations token) or an Executive may redirect a
 * department task afterwards — canReassignTask in src/lib/permissions.js.
 *
 * Pure — no React, no data layer.
 */

import { OPERATIONS_FALLBACK_ROLE } from "./taskErrorFound";

export const DEPARTMENTS = [
  {
    key: "resident_services",
    label: "Resident Services",
    seat: "RSC",
    configKey: "task_department_default_resident_services",
    roleKey: "resident_services_coordinator",
  },
  {
    key: "accounting",
    label: "Accounting",
    seat: "Accountant",
    configKey: "task_department_default_accounting",
    roleKey: "accounting_manager",
  },
  {
    key: "office",
    label: "Office",
    seat: "Office Assistant",
    configKey: "task_department_default_office",
    roleKey: "office_manager",
  },
];

/** app_config key for the monthly insurance-verification default assignee. */
export const INSURANCE_VERIFICATION_ASSIGNEE_KEY = "insurance_verification_default_assignee";

/** Every routing key an admin can set on Admin Users → Task routing. */
export const TASK_ROUTING_CONFIG_KEYS = [
  ...DEPARTMENTS.map((d) => d.configKey),
  INSURANCE_VERIFICATION_ASSIGNEE_KEY,
];

// ── Assignee-select encoding ─────────────────────────────────────────────────
// The "Assign to" select carries people (raw user id) and departments in one
// value space; departments are prefixed so they can never collide with an id.
export const DEPARTMENT_VALUE_PREFIX = "dept:";

export function departmentAssigneeValue(key) {
  return `${DEPARTMENT_VALUE_PREFIX}${key}`;
}

/** The department key encoded in a select value, or null for a person / blank. */
export function parseDepartmentValue(value) {
  if (typeof value !== "string" || !value.startsWith(DEPARTMENT_VALUE_PREFIX)) return null;
  const key = value.slice(DEPARTMENT_VALUE_PREFIX.length);
  return departmentByKey(key) ? key : null;
}

export function departmentByKey(key) {
  return DEPARTMENTS.find((d) => d.key === key) || null;
}

export function departmentLabel(key) {
  return departmentByKey(key)?.label || key || "";
}

// ── Config resolution ────────────────────────────────────────────────────────

function normEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/** app_config rows ({key, value}) → plain map. Later rows win on a dup key. */
export function configMapFromRows(rows) {
  const map = {};
  for (const r of rows || []) {
    if (r?.key) map[r.key] = r.value ?? null;
  }
  return map;
}

/**
 * The ACTIVE user a configured email points at, or null. Case-insensitive on
 * email, exactly like every other role/email join in this repo.
 */
export function resolveConfiguredUser(email, users) {
  const e = normEmail(email);
  if (!e) return null;
  return (users || []).find((u) => normEmail(u?.email) === e && u?.is_active !== false) || null;
}

/**
 * Who a department task goes to RIGHT NOW.
 *
 * @param {object} opts
 * @param {string} opts.departmentKey
 * @param {Record<string,string>} opts.config   app_config map (configMapFromRows)
 * @param {Array<object>} opts.users            ACTIVE user_profile rows
 * @param {(u:object)=>string[]} [opts.rolesFor] all-roles resolver, for the fallback
 * @returns {{user: object|null, fallback: boolean, reason: null|'unknown_department'|'unconfigured'|'inactive', configuredEmail: string|null}}
 */
export function resolveDepartmentAssignee({ departmentKey, config, users, rolesFor }) {
  const dept = departmentByKey(departmentKey);
  if (!dept) return { user: null, fallback: false, reason: "unknown_department", configuredEmail: null };
  const configuredEmail = config?.[dept.configKey] ? String(config[dept.configKey]).trim() : null;
  const direct = resolveConfiguredUser(configuredEmail, users);
  if (direct) return { user: direct, fallback: false, reason: null, configuredEmail };

  const reason = configuredEmail ? "inactive" : "unconfigured";
  const owner = (users || []).find((u) =>
    (rolesFor?.(u) || []).map((r) => String(r).toLowerCase()).includes(OPERATIONS_FALLBACK_ROLE),
  ) || null;
  return { user: owner, fallback: true, reason, configuredEmail };
}

/** source_entity_type that ties the shared copies of one department hand-off together. */
export const DEPARTMENT_TASK_SOURCE = "department_task";

/**
 * EVERY active holder of the department's role (primary or additional role),
 * default assignee first. Inactive logins and logins opted out of task
 * assignment are skipped. Each gets a shared copy; the first one done closes
 * the rest (trigger task_close_department_task_siblings).
 *
 * @returns {Array<object>} users; empty when nobody holds the role
 */
export function resolveDepartmentRecipients({ departmentKey, config, users, rolesFor }) {
  const dept = departmentByKey(departmentKey);
  if (!dept?.roleKey) return [];
  const holders = (users || []).filter(
    (u) =>
      u?.is_active !== false &&
      !u?.exclude_from_task_assignment &&
      (rolesFor?.(u) || []).map((r) => String(r).toLowerCase()).includes(dept.roleKey),
  );
  const def = resolveConfiguredUser(config?.[dept.configKey], users);
  return holders.sort((a, b) => (b.id === def?.id) - (a.id === def?.id));
}

/**
 * The routing_warning detail line for a fallback, so the event log and the
 * toast say the same thing.
 */
export function departmentFallbackDetail({ departmentKey, reason, configuredEmail, routedToName }) {
  const label = departmentLabel(departmentKey);
  const why = reason === "inactive"
    ? `${label} default assignee ${configuredEmail} is not an active user`
    : `${label} has no default assignee configured`;
  return routedToName
    ? `${why} — assigned to the platform owner (${routedToName}) instead`
    : `${why} — nobody could be assigned`;
}

// ── System Health ────────────────────────────────────────────────────────────

/**
 * One row per routing key: is it configured, and does it point at an active
 * user? Read by System Health (a section) and the Tasks page (a banner for the
 * people who can fix it). Insurance verification is checked the same way.
 *
 * @returns {Array<{key:string, label:string, seat:string, status:'ok'|'unconfigured'|'inactive', email:string|null, user:object|null}>}
 */
export function taskRoutingHealth({ config, users }) {
  const rows = [
    ...DEPARTMENTS.map((d) => ({ key: d.configKey, label: `${d.label} department`, seat: d.seat })),
    { key: INSURANCE_VERIFICATION_ASSIGNEE_KEY, label: "Insurance verification", seat: "default assignee" },
  ];
  return rows.map((row) => {
    const email = config?.[row.key] ? String(config[row.key]).trim() : null;
    if (!email) return { ...row, status: "unconfigured", email: null, user: null };
    const user = resolveConfiguredUser(email, users);
    return { ...row, status: user ? "ok" : "inactive", email, user };
  });
}

/** Human line for one unhealthy routing row. Null when healthy. */
export function taskRoutingIssueMessage(row) {
  if (!row || row.status === "ok") return null;
  if (row.status === "unconfigured") {
    return `${row.label}: no ${row.seat} is configured. New tasks for it go to the platform owner. Fix: Admin Users → Task routing.`;
  }
  return `${row.label}: the configured ${row.seat} (${row.email}) is not an active user. New tasks for it go to the platform owner. Fix: Admin Users → Task routing.`;
}
