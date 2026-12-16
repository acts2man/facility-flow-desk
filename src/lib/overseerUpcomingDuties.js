// The "Coming up" list on the Administrator Overseer's Today tab. Pure functions, shared by the desktop and phone screens.
//
// The database (overseer_upcoming_duties, migration 20261216091000) decides which duties are listed: a walkthrough, MAR check
// or scorecard that has been issued (rhythm.<duty>.issue_work_days_before work days before its due day; walkthrough = the Friday
// before, scorecards = the day before) and is not submitted yet, through its due day. This file only words each row.

const WEEKDAY_FMT = { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" };

/** "Monday, Dec 21" from a YYYY-MM-DD string; "" when it is not a date. */
export function dayLabel(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString("en-US", WEEKDAY_FMT);
}

/** Keep only well-formed rows; anything else is dropped, never guessed. */
export function normalizeUpcoming(r) {
  if (!r || r.ok !== true || !Array.isArray(r.items)) return [];
  return r.items.filter((x) => x && typeof x.duty === "string" && x.facility_id && x.due_date);
}

/** "Due today" or "Due Friday, Dec 18". */
export function dueLine(item) {
  if (item?.state === "due_today") return "Due today";
  return `Due ${dayLabel(item?.due_date)}`;
}

/** What she can do now: start it, or when it opens. A walkthrough counts for the week of the day it is done. */
export function startLine(item) {
  if (item?.usable_now) {
    if (item.duty === "scorecard" && item.parts_total) {
      return `You can do it now (${item.parts_done ?? 0} of ${item.parts_total} submitted).`;
    }
    return "You can do it now.";
  }
  return `You can start it on ${dayLabel(item?.usable_from)}.`;
}

export const homeLine = (item) => `${item?.home_number ? `#${item.home_number} ` : ""}${item?.home_name || ""}`.trim();

export const UPCOMING_HEADING = "Coming up";
