// Pure helpers for the leadership report. No React, no network.
import { todayLA } from "@/lib/dateLA";
import { CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS } from "@/lib/careHomeReportControls";

export const KINDS = [
  { key: "resident", label: "Resident scorecard" },
  { key: "facility", label: "Facility scorecard" },
  { key: "staff", label: "Staff scorecard" },
];

export const BASIS_MONDAY_LABEL = "Based on Monday's answers";
export const NO_WALKTHROUGH_NOTICE =
  "No walkthrough was submitted for this home this week, so there is no computed score to compare with.";

export const STATUS_LABELS = {
  met: "Met",
  needs_attention: "Needs attention",
  not_met: "Not met",
  na: "N/A",
};
export const statusLabel = (s) => (s ? STATUS_LABELS[s] || String(s) : "");

const CARD_STATUS_LABELS = { draft: "In progress", submitted: "Submitted", cancelled: "Cancelled" };
export const cardStatusLabel = (s) => CARD_STATUS_LABELS[s] || "Not started";

// ---- dates (all Pacific; plain YYYY-MM-DD strings, never a UTC slice) ----

function parseYmd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  return m ? { y: +m[1], mo: +m[2], d: +m[3] } : null;
}
function utcOf(ymd) {
  const p = parseYmd(ymd);
  return p ? Date.UTC(p.y, p.mo - 1, p.d) : null;
}
function ymdOfUtc(ms) {
  const dt = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function addDays(ymd, n) {
  const ms = utcOf(ymd);
  return ms == null ? null : ymdOfUtc(ms + n * 86400000);
}

/** The Monday on or before the date. */
export function mondayOnOrBefore(ymd) {
  const ms = utcOf(ymd);
  if (ms == null) return null;
  const dow = new Date(ms).getUTCDay(); // 0 Sun .. 6 Sat
  return ymdOfUtc(ms - ((dow + 6) % 7) * 86400000);
}

export const isMonday = (ymd) => utcOf(ymd) != null && new Date(utcOf(ymd)).getUTCDay() === 1;
export const currentWeekStart = (today = todayLA()) => mondayOnOrBefore(today);

/** Mondays from the current week back `count` weeks, newest first. */
export function weekOptions(count = 12, today = todayLA()) {
  const first = currentWeekStart(today);
  return Array.from({ length: count }, (_, i) => addDays(first, -7 * i));
}

export function fmtDate(ymd, opts = { month: "short", day: "numeric" }) {
  const p = parseYmd(ymd);
  if (!p) return "No date";
  return new Date(p.y, p.mo - 1, p.d).toLocaleDateString("en-US", opts);
}
export const fmtWeek = (ymd) => `Week of ${fmtDate(ymd, { month: "short", day: "numeric", year: "numeric" })}`;
export const fmtDue = (ymd) => (ymd ? `Due ${fmtDate(ymd, { weekday: "short", month: "short", day: "numeric" })}` : "No due date");

export function fmtSubmitted(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

// ---- numbers and cards ----

export function fmtScore(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return String(Number(Number(n).toFixed(2)));
}

/** "Late by 2 work days" or "" */
export function lateText(days) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return "";
  return `Late by ${n} work day${n === 1 ? "" : "s"}`;
}

/** What a kind's card says about itself. `card` may be undefined (nothing started for that kind). */
export function describeKind(card) {
  if (!card) return { started: false };
  const scores = card.scores || {};
  const submitted = card.status === "submitted";
  return {
    started: true,
    status: card.status,
    statusLabel: cardStatusLabel(card.status),
    computed: scores.computed ?? null,
    overseer: scores.overseer ?? null,
    gap: scores.gap ?? null,
    flagged: scores.gap_flag === true,
    // The database defaults basis to 'monday' even for a draft or a card with no walkthrough, so the label needs a computed score behind it.
    mondayBasis: scores.basis === "monday" && scores.computed !== null && scores.computed !== undefined,
    // A submitted card with no computed score means the home had no submitted walkthrough that week.
    noWalkthrough: submitted && (scores.computed === null || scores.computed === undefined),
    late: lateText(card.late_work_days),
    due: fmtDue(card.due_date),
    submittedAt: submitted ? fmtSubmitted(card.submitted_at) : "",
  };
}

export const homeTitle = (home) => `${home?.home_number ? `#${home.home_number} ` : ""}${home?.name || "Home"}`.trim();
export const anyFlagged = (home) => KINDS.some((k) => home?.kinds?.[k.key]?.scores?.gap_flag === true);

/** The item table rows of a scorecard_get answer. */
export function itemRows(answers) {
  return (Array.isArray(answers) ? answers : []).map((a) => ({
    code: a.item_code,
    label: a.label || a.item_code,
    ratingOnly: a.kind === "rating_only",
    computed: a.computed_status ? `${statusLabel(a.computed_status)} (${a.computed_points ?? "—"})` : "",
    rating: a.rating,
    status: statusLabel(a.status),
    reason: a.reason || "",
    sourceLabels: Array.isArray(a.source_labels) ? a.source_labels : [],
  }));
}

// ---- one home, and the tester home ----

/** The pilot test home (home 5) is left out of the all-homes reports (same list the Care Home Reports page and its database function use).
 *  The one-home Scorecards tab does NOT use it: owner decision 2026-12-12, scorecards belong to the home and home 5 is shown there for testing. */
export const isExcludedHome = (homeNumber) =>
  homeNumber !== null && homeNumber !== undefined && CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS.includes(String(homeNumber).trim());

/** Only this home's card from a scorecard_week_overview answer (home 5 included, for testing). -> the home object, or null. */
export function homeCardFor(homes, facilityId) {
  if (!facilityId || !Array.isArray(homes)) return null;
  const h = homes.find((x) => x && x.facility_id === facilityId);
  return h || null;
}
