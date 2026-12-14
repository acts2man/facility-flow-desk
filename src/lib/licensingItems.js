/**
 * Licensing — PURE helpers (no React, no data layer), so they unit-test in
 * node. The data layer is src/lib/licensingItemsData.js.
 *
 * Option lists are transcribed from supabase/migrations/20261009042645_licensing.sql.
 * Copied from the Permits & Projects helpers rather than shared, so no
 * section can move another.
 */

import { isSystemUser, isAssignable, resolveUserRole } from "@/lib/userVisibility";

export const KINDS = [
  { value: "application",    label: "Application (new RCFE license)" },
  { value: "license_change", label: "License change" },
  { value: "enforcement",    label: "Enforcement (CCLD)" },
  { value: "appeal",         label: "Appeals" },
  { value: "annual_visit",   label: "Annual Visits" },
];
export const KIND_SHORT = {
  application: "Application", license_change: "License change", enforcement: "Enforcement",
  appeal: "Appeals", annual_visit: "Annual Visits",
};

/**
 * THE stage list per kind — a PROPOSAL pending confirmation. The database
 * twin is public.licensing_stages(kind) in the migration above; a test fails
 * if the two disagree. To change a list: edit it here AND replace that one SQL
 * function in a new migration. The LAST stage of each list prompts
 * "Resolve now?" (it never closes anything by itself).
 */
const APPLICATION_STAGES = [
  { value: "preparing",             label: "Preparing" },
  { value: "submitted",             label: "Submitted" },
  { value: "under_review",          label: "Under review" },
  { value: "corrections_requested", label: "Corrections requested" },
  { value: "inspection",            label: "Inspection" },
  { value: "approved",              label: "Approved" },
];
export const STAGES_BY_KIND = {
  application: APPLICATION_STAGES,
  license_change: APPLICATION_STAGES,
  enforcement: [
    { value: "notice_received",    label: "Notice received" },
    { value: "response_due",       label: "Response due" },
    { value: "response_submitted", label: "Response submitted" },
    { value: "monitoring",         label: "Monitoring" },
    { value: "probation",          label: "Probation" },
    { value: "closed",             label: "Closed" },
  ],
  appeal: [
    { value: "preparing",          label: "Preparing" },
    { value: "filed",              label: "Filed" },
    { value: "hearing_scheduled",  label: "Hearing scheduled" },
    { value: "decision_pending",   label: "Decision pending" },
    { value: "decided",            label: "Decided" },
  ],
  annual_visit: [
    { value: "scheduled",          label: "Scheduled" },
    { value: "visit_completed",    label: "Visit completed" },
    { value: "report_received",    label: "Report received" },
    { value: "corrections_due",    label: "Corrections due" },
    { value: "closed",             label: "Closed" },
  ],
};

export const OUTCOMES = [
  { value: "approved",  label: "Approved" },
  { value: "withdrawn", label: "Withdrawn" },
  { value: "denied",    label: "Denied" },
  { value: "closed",    label: "Closed" },
  { value: "other",     label: "Other" },
];

/** Suggested values only — enforcement_action_type is free text. */
export const ENFORCEMENT_ACTION_SUGGESTIONS = [
  "NCC (notice of non-compliance)", "Citation", "Plan of correction", "Probation", "Revocation pending",
];

export const DOCUMENT_TYPES = [
  { value: "application",        label: "Application" },
  { value: "notice",             label: "Notice / letter from CCLD" },
  { value: "plan_of_correction", label: "Plan of correction" },
  { value: "correspondence",     label: "Correspondence" },
  { value: "inspection_report",  label: "Inspection report" },
  { value: "license",            label: "License" },
  { value: "other",              label: "Other" },
];

/** ISO weekday (1 = Monday … 7 = Sunday), matching licensing_item.review_weekday. */
export const WEEKDAYS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 7, label: "Sunday" },
];

export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
export const LICENSING_DOCUMENTS_BUCKET = "licensing-documents";
export const SIGNED_URL_SECONDS = 60;

export const DUE_PARAM = "due";
export const DUE_PARAM_VALUE = "monday";
export const LICENSING_DUE_URL = `/licensing?${DUE_PARAM}=${DUE_PARAM_VALUE}`;

/** Fixed label shown in place of a SYSTEM-role (app_manager / it_department) author. */
export const SYSTEM_AUTHOR_LABEL = "CRM Admin";

const labelFrom = (list) => (value) => list.find((o) => o.value === value)?.label || value || "—";
const ALL_STAGES = Object.values(STAGES_BY_KIND).flat();
/** Stage values are unique across kinds, so a label needs no kind. */
export const stageLabel = labelFrom(ALL_STAGES);
export const kindLabel = (k) => KIND_SHORT[k] || k || "—";
export const outcomeLabel = labelFrom(OUTCOMES);
export const documentTypeLabel = labelFrom(DOCUMENT_TYPES);
export const weekdayLabel = (n) => WEEKDAYS.find((w) => w.value === Number(n))?.label || "—";

/**
 * Every stage of every kind, once per value (the "All kinds" stage filter).
 * 'preparing' and 'closed' belong to more than one kind and share a label.
 */
export function allStageOptions() {
  const seen = new Set();
  return KINDS.flatMap((k) => stagesFor(k.value)).filter((s) => (seen.has(s.value) ? false : (seen.add(s.value), true)));
}

/** The stage list for a kind ([] for an unknown kind). */
export function stagesFor(kind) {
  return STAGES_BY_KIND[kind] || [];
}
export function firstStage(kind) {
  return stagesFor(kind)[0]?.value || null;
}
/** Reaching the LAST stage of the kind offers "Resolve now?"; nothing closes by itself. */
export function shouldOfferResolve(kind, newStage) {
  const list = stagesFor(kind);
  return list.length > 0 && list[list.length - 1].value === newStage;
}
export function stageIndex(kind, stage) {
  return stagesFor(kind).findIndex((s) => s.value === stage);
}

// ── Dates (calendar strings 'YYYY-MM-DD', no time zone involved) ─────────────

function parseYmd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}
function fmtYmd(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function addDays(ymd, n) {
  const d = parseYmd(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtYmd(d);
}
function isoWeekday(ymd) {
  const dow = parseYmd(ymd).getUTCDay(); // 0 = Sunday
  return dow === 0 ? 7 : dow;
}

/** JS twin of public.licensing_next_review_date(). */
export function nextReviewDate(fromYmd, everyDays = 7, weekday = 1) {
  if (!parseYmd(fromYmd)) return null;
  const every = Math.max(Number(everyDays) || 7, 1);
  if (weekday == null || weekday === "") return addDays(fromYmd, every);
  const base = addDays(fromYmd, Math.max(every - 6, 1));
  const shift = (Number(weekday) - isoWeekday(base) + 7) % 7;
  return addDays(base, shift);
}

export function isDueForReview(nextReviewYmd, todayYmd) {
  return Boolean(nextReviewYmd) && Boolean(todayYmd) && nextReviewYmd <= todayYmd;
}
export function isReviewOverdue(nextReviewYmd, todayYmd) {
  return Boolean(nextReviewYmd) && Boolean(todayYmd) && nextReviewYmd < todayYmd;
}
/** A deadline is shown red once it is today or past. */
export function isDeadlinePassed(deadlineYmd, todayYmd) {
  return Boolean(deadlineYmd) && Boolean(todayYmd) && deadlineYmd <= todayYmd;
}
/**
 * Why an open item is due (the tile rule): its review date OR its next
 * deadline is today or past. Returns "review" | "deadline" | "both" | null.
 */
export function dueReason(row, todayYmd) {
  if (!row || row.resolved_on || row.deleted_at) return null;
  const r = isDueForReview(row.next_review_date, todayYmd);
  const d = isDeadlinePassed(row.next_deadline_date, todayYmd);
  return r && d ? "both" : d ? "deadline" : r ? "review" : null;
}

// ── Authors ─────────────────────────────────────────────────────────────────

const personName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

/**
 * The one author-label function every Licensing screen uses (and the Tasks
 * page uses for licensing tasks only). A SYSTEM-role account renders as
 * "CRM Admin"; everyone else keeps their normal name. Records store ids only.
 */
export function makeLicensingAuthorLabel(userById = {}, roleSource = []) {
  return (id) => {
    if (!id) return "—";
    const u = userById?.[id];
    if (!u) return "Unknown";
    if (isSystemUser(u, roleSource)) return SYSTEM_AUTHOR_LABEL;
    return personName(u);
  };
}

// ── Responsible person ──────────────────────────────────────────────────────

/**
 * Who may be NAMED as the responsible person: primary role executive_director,
 * home_director or compliance_manager. Twin of public.licensing_assignable_user(),
 * which re-checks it in the database. A system-role login (app_manager /
 * it_department) is never offered, and is never shown by name anywhere.
 */
export const RESPONSIBLE_ROLES = ["executive_director", "home_director", "compliance_manager"];

export const licensingPersonName = personName;

/**
 * The people the "Responsible person" dropdown offers. Built from the SAME inputs
 * as the Tasks "Assign to" list (active users, not opted out of task assignment,
 * isAssignable from userVisibility) and then narrowed to RESPONSIBLE_ROLES.
 * @param {Array<object>} users  active user_profile rows
 * @param {Array<object>} assignments  functional_assignment rows
 * @returns {Array<{id:string,name:string,role:string}>} sorted by name
 */
export function licensingResponsibleCandidates(users, assignments) {
  return (users || [])
    .filter((u) => u?.is_active !== false && !u?.exclude_from_task_assignment)
    .filter((u) => isAssignable(u, assignments) && !isSystemUser(u, assignments))
    .map((u) => ({ id: u.id, name: personName(u), role: resolveUserRole(u, assignments) }))
    .filter((p) => RESPONSIBLE_ROLES.includes(p.role))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ── Facility / LLC ──────────────────────────────────────────────────────────

/** With a home the LLC is ALWAYS the home's llc_id (the database enforces the same). */
export function effectiveLlcId({ facilityId, llcId }, facilities = []) {
  if (facilityId) return facilities.find((f) => f.id === facilityId)?.llc_id || null;
  return llcId || null;
}

export function facilityLabel(f) {
  if (!f) return "—";
  return f.home_number ? `#${f.home_number} ${f.name}` : f.name;
}

// ── Filters ─────────────────────────────────────────────────────────────────

/**
 * Filter list rows (licensing_item_summary). Removed items never show;
 * resolved ones only on request. "Due" = review date OR deadline today/past.
 */
export function filterItems(rows, { stage = "all", kind = "all", dueOnly = false, includeResolved = false, today } = {}) {
  return (rows || []).filter((r) => {
    if (r.deleted_at) return false;
    if (!includeResolved && r.resolved_on) return false;
    if (kind !== "all" && r.kind !== kind) return false;
    if (stage !== "all" && r.stage !== stage) return false;
    if (dueOnly && !dueReason(r, today)) return false;
    return true;
  });
}
