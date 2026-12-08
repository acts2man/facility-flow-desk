import { facilitiesInScope } from "@/lib/reportScope";

// Care Home Reports — the page-level pickers (Home, Week). Pure helpers; the page owns the state.

/**
 * Home numbers the report database function never reports (the pilot test home). The Home picker leaves them out so
 * nobody picks a home that can only ever answer "nothing". Mirrors `c_home` in
 * supabase/migrations/20261207034443_overseer_accountability_report.sql; overseerAccountability.test.js reads the SQL.
 */
export const CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS = ["5"];

export const ALL_HOMES = "all";

/**
 * Home picker options: active homes by name (the same list the Financial Reports Home dropdown uses,
 * facilitiesInScope with no LLC scope), minus the excluded home numbers. The "#NN" prefix is a UI label,
 * so `name` is the clean name and `homeNumber` is what report rows carry. A home with no number is left out:
 * report rows identify a home by its number, so such a home could never match anything (18 of 47 active homes on
 * 2026-12-07).
 */
export function careHomeOptions(facilities) {
  return facilitiesInScope(facilities, null)
    .filter((f) => String(f?.home_number ?? "").trim() !== "")
    .filter((f) => !CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS.includes(String(f.home_number).trim()))
    .map((f) => ({
      id: f.id,
      name: String(f.name || "").replace(/^#\d+\s*/, "").trim() || "Unnamed home",
      homeNumber: String(f.home_number).trim(),
    }));
}

/** "#12 Twelve Oaks", or just the name when the home has no number. */
export function careHomeLabel(opt) {
  return opt.homeNumber ? `#${opt.homeNumber} ${opt.name}` : opt.name;
}

/** The home number a report should narrow to, or null for All Homes / an unknown id. */
export function selectedHomeNumber(homeId, options) {
  if (!homeId || homeId === ALL_HOMES) return null;
  const o = (options || []).find((x) => x.id === homeId);
  return o && o.homeNumber ? o.homeNumber : null;
}

// ── weeks ───────────────────────────────────────────────────────────────────
// Monday-based, the same week rule as the database's overseer__week_start (the week report functions take a Monday).
function parseYmd(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmtYmd(dt) {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}
export function addDays(ymd, n) {
  const dt = parseYmd(ymd);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fmtYmd(dt);
}
/** Monday of the week containing `ymd` (the same week rule as the database's overseer__week_start). */
export function weekStart(ymd) {
  const dt = parseYmd(ymd);
  const isoDow = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
  return addDays(ymd, -(isoDow - 1));
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(ymd) {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).slice(0, 10).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
/** "Dec 1 - Dec 7, 2026" for the week starting `monday`. */
export function weekRangeLabel(monday) {
  const end = addDays(monday, 6);
  const [y1, m1, d1] = monday.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  const a = `${MONTHS[m1 - 1]} ${d1}${y1 !== y2 ? `, ${y1}` : ""}`;
  return `${a} - ${MONTHS[m2 - 1]} ${d2}, ${y2}`;
}
/**
 * The weeks the picker offers: this week first, then back `count - 1` more. `today` is the Pacific day
 * (todayLA()), passed in so a test can fix it.
 */
export function recentWeeks(today, count = 12) {
  const cur = weekStart(today);
  return Array.from({ length: count }, (_, i) => {
    const value = addDays(cur, -7 * i);
    return { value, label: `${i === 0 ? "This week: " : ""}${weekRangeLabel(value)}` };
  });
}

