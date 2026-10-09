/**
 * Permits & Projects — PURE helpers (no React, no data layer), so they
 * unit-test in node. The data layer is src/lib/permitItemsData.js.
 *
 * Option lists are transcribed from the CHECK constraints in
 * supabase/migrations/20261009040006_permits_projects.sql. Copied from the
 * Lawsuits helpers (src/lib/legalCases.js) rather than shared, so neither
 * section can move the other.
 */

import { isSystemUser } from "@/lib/userVisibility";

/** The six steps of the stage tracker, in order. Moves may go backward. */
export const STAGES = [
  { value: "plan_drafted",          label: "Plan drafted" },
  { value: "submitted",             label: "Submitted" },
  { value: "corrections_requested", label: "Corrections requested" },
  { value: "approved",              label: "Approved" },
  { value: "inspection",            label: "Inspection" },
  { value: "final",                 label: "Final" },
];

export const KINDS = [
  { value: "permit",  label: "Permit" },
  { value: "project", label: "Project" },
];

export const OUTCOMES = [
  { value: "completed", label: "Completed" },
  { value: "withdrawn", label: "Withdrawn" },
  { value: "denied",    label: "Denied" },
  { value: "other",     label: "Other" },
];

export const DOCUMENT_TYPES = [
  { value: "plans",             label: "Plans" },
  { value: "permit",            label: "Permit" },
  { value: "correspondence",    label: "Correspondence" },
  { value: "inspection_report", label: "Inspection report" },
  { value: "invoice",           label: "Invoice" },
  { value: "other",             label: "Other" },
];

/** ISO weekday (1 = Monday … 7 = Sunday), matching permit_item.review_weekday. */
export const WEEKDAYS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 7, label: "Sunday" },
];

/** Per-file ceiling — the bucket's file_size_limit and the table CHECK. */
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

/** The private bucket. Signed URLs only; never a public URL. */
export const PERMIT_DOCUMENTS_BUCKET = "permit-documents";

/** Signed-URL lifetime for opening a document. */
export const SIGNED_URL_SECONDS = 60;

/** `/permits-projects?due=monday` opens the list with "Due for Monday review" on. */
export const DUE_PARAM = "due";
export const DUE_PARAM_VALUE = "monday";
export const PERMITS_DUE_URL = `/permits-projects?${DUE_PARAM}=${DUE_PARAM_VALUE}`;

/** Fixed label shown in place of a SYSTEM-role (app_manager / it_department) author. */
export const SYSTEM_AUTHOR_LABEL = "CRM Admin";

const labelFrom = (list) => (value) => list.find((o) => o.value === value)?.label || value || "—";
export const stageLabel = labelFrom(STAGES);
export const kindLabel = labelFrom(KINDS);
export const outcomeLabel = labelFrom(OUTCOMES);
export const documentTypeLabel = labelFrom(DOCUMENT_TYPES);
export const weekdayLabel = (n) => WEEKDAYS.find((w) => w.value === Number(n))?.label || "—";

/** Index of a stage in the tracker (0-5), -1 when unknown. */
export function stageIndex(stage) {
  return STAGES.findIndex((s) => s.value === stage);
}

/** Reaching Final does not close anything — the page offers "Resolve now?". */
export function shouldOfferResolve(newStage) {
  return newStage === "final";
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

/**
 * Next review date for a cadence — the JS twin of
 * public.permit_next_review_date(). With a weekday: the first date on that
 * weekday at least max(1, everyDays - 6) days after `fromYmd`. Without one:
 * fromYmd + everyDays.
 *
 * @param {string} fromYmd    'YYYY-MM-DD' (pass todayLA())
 * @param {number} everyDays  review_every_days (default 7)
 * @param {number|null} weekday  review_weekday, ISO 1-7, or null
 * @returns {string|null} 'YYYY-MM-DD'
 */
export function nextReviewDate(fromYmd, everyDays = 7, weekday = 1) {
  if (!parseYmd(fromYmd)) return null;
  const every = Math.max(Number(everyDays) || 7, 1);
  if (weekday == null || weekday === "") return addDays(fromYmd, every);
  const base = addDays(fromYmd, Math.max(every - 6, 1));
  const shift = (Number(weekday) - isoWeekday(base) + 7) % 7;
  return addDays(base, shift);
}

/** True when a next-review date is today or earlier ("due for Monday review"). */
export function isDueForReview(nextReviewYmd, todayYmd) {
  return Boolean(nextReviewYmd) && Boolean(todayYmd) && nextReviewYmd <= todayYmd;
}

/** True when a next-review date is strictly before today (shown in red). */
export function isReviewOverdue(nextReviewYmd, todayYmd) {
  return Boolean(nextReviewYmd) && Boolean(todayYmd) && nextReviewYmd < todayYmd;
}

// ── Authors ─────────────────────────────────────────────────────────────────

const personName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

/**
 * The one author-label function every Permits & Projects screen uses (and the
 * Tasks page uses for permit tasks only). A SYSTEM-role account (app_manager /
 * it_department, per userVisibility.SYSTEM_ROLES) renders as "CRM Admin";
 * everyone else keeps their normal name. Records store only user ids.
 *
 * @param {Record<string, object>} userById  user_profile rows keyed by id
 * @param {Array<object>|Record<string,string>} roleSource  functional_assignment rows or role map
 * @returns {(id: string|null|undefined) => string}
 */
export function makePermitAuthorLabel(userById = {}, roleSource = []) {
  return (id) => {
    if (!id) return "—";
    const u = userById?.[id];
    if (!u) return "Unknown";
    if (isSystemUser(u, roleSource)) return SYSTEM_AUTHOR_LABEL;
    return personName(u);
  };
}

// ── Facility / LLC ──────────────────────────────────────────────────────────

/**
 * The LLC an item will carry. With a facility it is ALWAYS the facility's
 * llc_id (CLAUDE.md §3 rule 3 — the database trigger enforces the same);
 * without one, whatever LLC was picked.
 */
export function effectiveLlcId({ facilityId, llcId }, facilities = []) {
  if (facilityId) return facilities.find((f) => f.id === facilityId)?.llc_id || null;
  return llcId || null;
}

/** "#23 Sunrise" — the UI facility label (PDF-free, so the prefix stays). */
export function facilityLabel(f) {
  if (!f) return "—";
  return f.home_number ? `#${f.home_number} ${f.name}` : f.name;
}

// ── Filters ─────────────────────────────────────────────────────────────────

/**
 * Filter list rows (permit_item_summary). Removed items never show; resolved
 * items show only when asked for.
 * @param {object[]} rows
 * @param {{stage?: string, kind?: string, dueOnly?: boolean, includeResolved?: boolean, today: string}} f
 */
export function filterItems(rows, { stage = "all", kind = "all", dueOnly = false, includeResolved = false, today } = {}) {
  return (rows || []).filter((r) => {
    if (r.deleted_at) return false;
    if (!includeResolved && r.resolved_on) return false;
    if (stage !== "all" && r.stage !== stage) return false;
    if (kind !== "all" && r.kind !== kind) return false;
    if (dueOnly && !(!r.resolved_on && isDueForReview(r.next_review_date, today))) return false;
    return true;
  });
}
