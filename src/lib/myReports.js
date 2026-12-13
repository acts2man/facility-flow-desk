// Pure rules for "My Reports" (the overseer's weekly report). No React, no network.
// The database function overseer_my_reports() decides every row; nothing here counts, filters or scores anything.
import { todayLA } from "@/lib/dateLA";
import { addDays, currentWeekStart, fmtDate } from "@/components/overseer/report/reportLogic";

export const ALL_HOMES = "all";

export const SECTION_TITLES = Object.freeze({
  tasks: "Late tasks",
  visits_over: "Visits that ran over time",
  visit_minutes: "Visit minutes",
});

export const NO_SCORECARDS_TEXT = "No scorecards for this home this week.";
export const NO_ROWS_TEXT = { tasks: "Nothing was late this week.", visits_over: "No visit ran over time this week." };

/** Mondays from this week back to the start week (newest first). Never earlier than the start week, never later than this week. */
export function myReportsWeekOptions(startWeek, today = todayLA()) {
  const newest = currentWeekStart(today);
  const floor = startWeek && /^\d{4}-\d{2}-\d{2}$/.test(startWeek) ? startWeek : newest;
  const out = [];
  for (let w = newest; w >= floor && out.length < 60; w = addDays(w, -7)) out.push(w);
  return out.length ? out : [newest];
}

/** "Mon Dec 7 - Sun Dec 13" */
export function weekRangeText(weekStart) {
  if (!weekStart) return "";
  const end = addDays(weekStart, 6);
  const o = { weekday: "short", month: "short", day: "numeric" };
  return `${fmtDate(weekStart, o)} - ${fmtDate(end, o)}`;
}

/** A section answer with a missing or odd shape is shown as "not available", never as zero rows. */
export function sectionOf(report, key) {
  const s = report && report[key];
  if (!s || typeof s !== "object" || !["rows", "none", "not_tracked"].includes(s.state)) {
    return { state: "not_tracked", note: "This part could not be read.", rows: [] };
  }
  return { state: s.state, note: s.note || "", rows: Array.isArray(s.rows) ? s.rows : [] };
}

export const homeLabel = (h) => `${h?.home_number ? `#${h.home_number} ` : ""}${h?.name || "Home"}`.trim();

/** The facility id sent to the database: one home, or null for all of her homes. */
export const facilityArg = (choice) => (choice && choice !== ALL_HOMES ? choice : null);

/** Minutes as "1 h 5 min" / "45 min" / "0 min". */
export function fmtMinutes(n) {
  if (n === null || n === undefined || n === "") return "-";
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v < 0) return "-";
  if (v < 60) return `${v} min`;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
