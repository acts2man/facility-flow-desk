/**
 * Lawsuits — PURE helpers (no React, no data layer), so they unit-test in node.
 * The data layer is src/lib/legalCasesData.js.
 *
 * Option lists are transcribed from the CHECK constraints in
 * supabase/migrations/20261009010601_lawsuits_legal_case.sql and (parties,
 * court dates) 20261012012549_lawsuit_parties_court_dates.sql.
 *
 * Nothing here stores a total. Settlement "paid so far / remaining /
 * installments left" are computed from the payment rows every time.
 */

import { isSystemUser } from "@/lib/userVisibility";

/** The five steps of the stage tracker, in order. */
export const STAGES = [
  { value: "tracking",  label: "Tracking only" },
  { value: "served",    label: "Formally served" },
  { value: "discovery", label: "Discovery" },
  { value: "mediation", label: "Mediation" },
  { value: "resolved",  label: "Resolution" },
];
/** Stages "Move stage" may target. Resolution is reached only through Resolve. */
export const MOVABLE_STAGES = STAGES.filter((s) => s.value !== "resolved");

export const DISCOVERY_TURNS = [
  { value: "ours",    label: "Our turn" },
  { value: "theirs",  label: "Their turn" },
  { value: "both",    label: "Both sides" },
  { value: "unknown", label: "Unknown" },
];

export const RESOLUTION_TYPES = [
  { value: "names_removed", label: "Names removed" },
  { value: "dismissed",     label: "Dismissed" },
  { value: "settled",       label: "Settled" },
  { value: "judgment",      label: "Judgment" },
  { value: "other",         label: "Other" },
];

export const PAYMENT_TYPES = [
  { value: "attorney_fee",           label: "Attorney fee" },
  { value: "settlement_lump_sum",    label: "Settlement lump sum" },
  { value: "settlement_installment", label: "Settlement installment" },
  { value: "court_fee",              label: "Court fee" },
  { value: "other",                  label: "Other" },
];

/**
 * legal_document.document_type, in dropdown order. Mirrors the CHECK
 * legal_document_document_type_check (latest: migration
 * 20261014210223_legal_document_more_types.sql); legalDocumentTypes.test.js
 * fails if the two lists differ. The exact court paper name goes in `title`.
 */
export const DOCUMENT_TYPES = [
  { value: "complaint_summons",        label: "Complaint / summons" },
  { value: "cross_complaint",          label: "Cross-complaint / summons" },
  { value: "answer",                   label: "Answer" },
  { value: "proof_of_service",         label: "Proof of service" },
  { value: "default_judgment_papers",  label: "Default / judgment papers" },
  { value: "motion_brief_declaration", label: "Motion / brief / declaration" },
  { value: "case_management",          label: "Case management" },
  { value: "tentative_ruling",         label: "Tentative ruling" },
  { value: "minute_order",             label: "Minute order" },
  { value: "court_order",              label: "Court order" },
  { value: "substitution_of_attorney", label: "Substitution of attorney" },
  { value: "notice",                   label: "Notice" },
  { value: "discovery",                label: "Discovery" },
  { value: "attorney_invoice",         label: "Attorney invoice" },
  { value: "settlement_agreement",     label: "Settlement agreement" },
  { value: "correspondence",           label: "Correspondence" },
  { value: "other",                    label: "Other" },
];

/** legal_party.side */
export const PARTY_SIDES = [
  { value: "plaintiff",         label: "Plaintiff" },
  { value: "defendant",         label: "Defendant" },
  { value: "cross_complainant", label: "Cross-complainant" },
  { value: "cross_defendant",   label: "Cross-defendant" },
  { value: "other",             label: "Other" },
];

/** legal_party.default_status */
export const DEFAULT_STATUSES = [
  { value: "none",                       label: "No default" },
  { value: "default_entered",            label: "Default entered" },
  { value: "default_denied",             label: "Default denied" },
  { value: "default_judgment_requested", label: "Default judgment requested" },
  { value: "default_set_aside",          label: "Default set aside" },
  { value: "judgment_entered",           label: "Judgment entered" },
];

/** The default statuses counted by legal_case_summary.default_party_count (the red "Default" badge). */
export const DEFAULT_ALERT_STATUSES = ["default_entered", "default_judgment_requested"];

/** legal_court_date.status */
export const COURT_DATE_STATUSES = [
  { value: "scheduled",   label: "Scheduled" },
  { value: "held",        label: "Held" },
  { value: "continued",   label: "Continued" },
  { value: "vacated",     label: "Vacated" },
  { value: "rescheduled", label: "Rescheduled" },
];

/** A still-scheduled court date this many days out (or past) puts the case on the review tile. */
export const HEARING_WINDOW_DAYS = 14;

/** Shown for a party with no attorney on record. */
export const NO_ATTORNEY_LABEL = "No attorney listed";

/** ISO weekday (1 = Monday … 7 = Sunday), matching legal_case.review_weekday. */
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
export const LEGAL_DOCUMENTS_BUCKET = "legal-documents";

/** Signed-URL lifetime for opening a document. */
export const SIGNED_URL_SECONDS = 60;

/** `/lawsuits?due=monday` opens the list with "Due for Monday review" on. */
export const DUE_PARAM = "due";
export const DUE_PARAM_VALUE = "monday";
export const LAWSUITS_DUE_URL = `/lawsuits?${DUE_PARAM}=${DUE_PARAM_VALUE}`;

/** Fixed label shown in place of a SYSTEM-role (app_manager / it_department) author. */
export const SYSTEM_AUTHOR_LABEL = "CRM Admin";

const labelFrom = (list) => (value) => list.find((o) => o.value === value)?.label || value || "—";
export const stageLabel = labelFrom(STAGES);
export const discoveryTurnLabel = labelFrom(DISCOVERY_TURNS);
export const resolutionTypeLabel = labelFrom(RESOLUTION_TYPES);
export const paymentTypeLabel = labelFrom(PAYMENT_TYPES);
export const documentTypeLabel = labelFrom(DOCUMENT_TYPES);
export const partySideLabel = labelFrom(PARTY_SIDES);
export const defaultStatusLabel = labelFrom(DEFAULT_STATUSES);
export const courtDateStatusLabel = labelFrom(COURT_DATE_STATUSES);
export const weekdayLabel = (n) => WEEKDAYS.find((w) => w.value === Number(n))?.label || "—";

/** Index of a stage in the tracker (0-4), -1 when unknown. */
export function stageIndex(stage) {
  return STAGES.findIndex((s) => s.value === stage);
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
 * public.legal_next_review_date(). With a weekday: the first date on that
 * weekday at least max(1, everyDays - 6) days after `fromYmd` (weekly Monday
 * logged on a Wednesday → the coming Monday). Without one: fromYmd + everyDays.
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

/**
 * True when a still-scheduled court date is within HEARING_WINDOW_DAYS of
 * today, or today / past — the JS twin of the lawsuit block's hearing test in
 * public.review_due_items(). Pass legal_case_summary.earliest_scheduled_court_date.
 */
export function isHearingDue(earliestScheduledYmd, todayYmd) {
  if (!parseYmd(earliestScheduledYmd) || !parseYmd(todayYmd)) return false;
  return earliestScheduledYmd <= addDays(todayYmd, HEARING_WINDOW_DAYS);
}

// ── Parties & court dates ───────────────────────────────────────────────────

/** "Name, Firm" / "Name" / "Firm" — or "No attorney listed". */
export function attorneyLabel(party) {
  const parts = [party?.attorney_name, party?.attorney_firm].map((v) => String(v ?? "").trim()).filter(Boolean);
  return parts.length ? parts.join(", ") : NO_ATTORNEY_LABEL;
}

/** True when this party's default status raises the red "Default" badge. */
export function isDefaultAlert(party) {
  return DEFAULT_ALERT_STATUSES.includes(party?.default_status);
}

/** Court dates by date, then time (no time last), then entry order. Does not mutate. */
export function sortCourtDates(rows) {
  return [...(rows || [])].sort((a, b) =>
    String(a.event_date || "").localeCompare(String(b.event_date || ""))
    || String(a.event_time || "99").localeCompare(String(b.event_time || "99"))
    || String(a.created_at || "").localeCompare(String(b.created_at || "")));
}

/** "08:30:00" → "8:30 AM"; null/blank → "". */
export function formatCourtTime(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  if (!m) return "";
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** Only http(s) links are rendered as links; anything else (javascript:, data:, a typo) is null. */
export function safeHttpUrl(url) {
  const v = String(url || "").trim();
  if (!/^https?:\/\//i.test(v)) return null;
  try {
    return new URL(v).href;
  } catch {
    return null;
  }
}

// ── Money (computed, never stored) ──────────────────────────────────────────

const cents = (n) => Math.round((Number(n) || 0) * 100);
const fromCents = (c) => c / 100;

/** Sum of every payment's amount. */
export function totalPaid(payments) {
  return fromCents((payments || []).reduce((s, p) => s + cents(p?.amount), 0));
}

/**
 * Settlement position, or null when no settlement fields are filled.
 *   total               settlement_total, else lump + amount x count
 *   paidSoFar           sum of settlement_lump_sum + settlement_installment payments
 *   remaining           total - paidSoFar (never below 0)
 *   installmentsPaid    count of settlement_installment payments
 *   installmentsLeft    installment_count - installmentsPaid (never below 0)
 *
 * Test example: 36,000 lump + 18 x 3,000 = 90,000 total; 36,000 + 17 x 3,000 =
 * 87,000 paid; 3,000 remaining; 1 installment left.
 */
export function settlementSummary(legalCase, payments) {
  const c = legalCase || {};
  const hasAny = [c.settlement_total, c.settlement_lump_sum, c.settlement_installment_amount, c.settlement_installment_count]
    .some((v) => v !== null && v !== undefined && v !== "");
  if (!hasAny) return null;

  const lump = cents(c.settlement_lump_sum);
  const instAmt = cents(c.settlement_installment_amount);
  const instCount = Number(c.settlement_installment_count) || 0;
  const totalC = c.settlement_total !== null && c.settlement_total !== undefined && c.settlement_total !== ""
    ? cents(c.settlement_total)
    : lump + instAmt * instCount;

  const settlementPayments = (payments || []).filter((p) =>
    p?.payment_type === "settlement_lump_sum" || p?.payment_type === "settlement_installment");
  const paidC = settlementPayments.reduce((s, p) => s + cents(p.amount), 0);
  const installmentsPaid = settlementPayments.filter((p) => p.payment_type === "settlement_installment").length;

  return {
    total: fromCents(totalC),
    paidSoFar: fromCents(paidC),
    remaining: fromCents(Math.max(totalC - paidC, 0)),
    installmentsPaid,
    installmentsLeft: instCount ? Math.max(instCount - installmentsPaid, 0) : null,
  };
}

export function formatMoney(n) {
  const v = Number(n) || 0;
  return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

// ── Authors ─────────────────────────────────────────────────────────────────

const personName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

/**
 * Build the one author-label function every Lawsuits screen uses (and the
 * Tasks page uses for lawsuit tasks only). A SYSTEM-role account (app_manager /
 * it_department, per userVisibility.SYSTEM_ROLES) renders as "CRM Admin";
 * everyone else keeps their normal name. Records store only user ids.
 *
 * @param {Record<string, object>} userById  user_profile rows keyed by id
 * @param {Array<object>|Record<string,string>} roleSource  functional_assignment rows or role map
 * @returns {(id: string|null|undefined) => string}
 */
export function makeLegalAuthorLabel(userById = {}, roleSource = []) {
  return (id) => {
    if (!id) return "—";
    const u = userById?.[id];
    if (!u) return "Unknown";
    if (isSystemUser(u, roleSource)) return SYSTEM_AUTHOR_LABEL;
    return personName(u);
  };
}

// ── Filters ─────────────────────────────────────────────────────────────────

/** Lowercase and drop every space, so "24CV 017266" finds "24CV017266". */
const normalizeSearch = (v) => String(v ?? "").toLowerCase().replace(/\s+/g, "");

/**
 * List search box: case number, caption (legal_name) or nickname contains the
 * query, case-insensitive and ignoring spaces. A blank query matches everything.
 * @param {object} row
 * @param {string} query
 */
export function matchesCaseSearch(row, query) {
  const q = normalizeSearch(query);
  if (!q) return true;
  return [row?.case_number, row?.legal_name, row?.nickname].some((v) => normalizeSearch(v).includes(q));
}

/**
 * legal_case_summary has no case_number; the list reads it from legal_case
 * (id + case_number only) and joins it on here.
 * @param {object[]} summaries
 * @param {{id: string, case_number: string|null}[]} numbers
 */
export function withCaseNumbers(summaries, numbers) {
  const byId = new Map((numbers || []).map((n) => [n.id, n.case_number]));
  return (summaries || []).map((r) => ({ ...r, case_number: byId.get(r.id) ?? r.case_number ?? null }));
}

/**
 * Filter list rows (legal_case_summary) by stage / LLC / due-for-review.
 * "Due" matches review_due_items(): review date today or earlier, OR a
 * still-scheduled court date within HEARING_WINDOW_DAYS (or past).
 * @param {object[]} rows
 * @param {{stage?: string, llcId?: string, dueOnly?: boolean, includeResolved?: boolean, search?: string, today: string}} f
 */
export function filterCases(rows, { stage = "all", llcId = "all", dueOnly = false, includeResolved = false, search = "", today } = {}) {
  return (rows || []).filter((r) => {
    if (!matchesCaseSearch(r, search)) return false;
    if (!includeResolved && stage !== "resolved" && r.stage === "resolved") return false;
    if (stage !== "all" && r.stage !== stage) return false;
    if (llcId !== "all" && (r.llc_id || "") !== llcId) return false;
    if (dueOnly && !(r.stage !== "resolved"
      && (isDueForReview(r.next_review_date, today) || isHearingDue(r.earliest_scheduled_court_date, today)))) return false;
    return true;
  });
}

// ── Our strategy ─────────────────────────────────────────────────────────────

/** Mirrors legal_case_our_strategy_length_check and legal_case_set_strategy. */
export const STRATEGY_MAX_CHARS = 5000;

/**
 * Save is allowed only when the trimmed draft differs from what is saved and
 * fits the limit. Blank is a valid save (it clears the strategy).
 */
export function canSaveStrategy(draft, saved) {
  // The counter and this check use the raw length, so the UI never shows a
  // red count next to an enabled Save. (The RPC checks the trimmed text.)
  if ((draft ?? "").length > STRATEGY_MAX_CHARS) return false;
  return (draft ?? "").trim() !== (saved ?? "").trim();
}
