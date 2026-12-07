// ─────────────────────────────────────────────────────────────────────────────
// Overseer accountability — a report inside Care Home Reports (the list in
// src/lib/careHomeReports.js, page src/pages/CareHomeReports.jsx). Same shape as Former Residents:
//
//   * ONE database function holds every rule: public.overseer_accountability_report(p_week_start)
//     (read-only, executives only, the SQL twin of canViewOverseerAccountability()).
//     The screen, CSV, Excel and PDF are all built from the rows it returned.
//   * Four sections per overseer, per week: walkthroughs started but not finished, visits needing review,
//     tasks not done on time, extension requests.
//   * A section the data cannot answer yet comes back as state "not_tracked" with the reason; the screen shows
//     "Not tracked yet - <reason>", NEVER a 0. Only a tracked section can say "nothing found".
//   * This file decides nothing about who or what is counted. It only groups and prints.
// ─────────────────────────────────────────────────────────────────────────────

export const OVERSEER_ACCOUNTABILITY_REPORT_ID = "overseer_accountability";
export const NOT_TRACKED_LABEL = "Not tracked yet";
export const NOTHING_FOUND_LABEL = "Nothing found";
export const MISSING_SECTION_NOTE = "The report did not answer for this section.";

/** The four sections, in the order the report prints them. `id` is the value of the `section` column. */
export const SECTIONS = [
  { id: "walkthroughs", label: "Walkthroughs started but not finished", dateLabel: "Was due", daysLabel: "Days past due" },
  { id: "visits",       label: "Visits needing review",                 dateLabel: "Visit date", daysLabel: "" },
  { id: "tasks",        label: "Tasks not done on time",                dateLabel: "Due", daysLabel: "Days late" },
  { id: "extensions",   label: "Extensions",                            dateLabel: "Requested", daysLabel: "Days moved" },
];

// ── weeks ───────────────────────────────────────────────────────────────────
// The week helpers are shared by the Care Home Reports page (its Week picker) and live in careHomeReportControls.js;
// re-exported here so this report's own tests and screen keep importing them from one place.
export { addDays, weekStart, shortDate, weekRangeLabel, recentWeeks } from "@/lib/careHomeReportControls";

export const overseerAccountabilityRpcArgs = (week) => ({ p_week_start: week || null });
export const overseerAccountabilityQueryKey = (week) => ["overseer-accountability-report", week || null];

// ── rows -> overseer blocks ─────────────────────────────────────────────────
/**
 * One block per overseer, each with exactly the four sections, in order. A section the function did not return at
 * all is shown as NOT TRACKED (never as an empty "nothing found"), so a gap can never read as good news.
 */
export function groupByOverseer(rows) {
  const byOverseer = new Map();
  for (const r of rows || []) {
    if (!byOverseer.has(r.overseer_id)) byOverseer.set(r.overseer_id, { id: r.overseer_id, name: r.overseer_name, rows: [] });
    byOverseer.get(r.overseer_id).rows.push(r);
  }
  return [...byOverseer.values()].map((o) => ({
    id: o.id,
    name: o.name,
    sections: SECTIONS.map((sec) => {
      const mine = o.rows.filter((r) => r.section === sec.id);
      if (!mine.length) return { ...sec, state: "not_tracked", note: MISSING_SECTION_NOTE, items: [] };
      const first = mine[0];
      if (mine.some((r) => r.state === "not_tracked")) return { ...sec, state: "not_tracked", note: first.note || MISSING_SECTION_NOTE, items: [] };
      const items = mine.filter((r) => r.state === "rows");
      if (!items.length) return { ...sec, state: "none", note: first.note || "", items: [] };
      return { ...sec, state: "rows", note: "", items };
    }),
  }));
}

/** The note a section shows when the Home picker narrowed all its items away (a derived, honest "none"). */
export const NO_ITEMS_AT_HOME_NOTE = "No items at this home this week.";

/**
 * Narrow the grouped blocks to one home (the page's Home picker). Only NARROWS, in input order: a section's items
 * are filtered by their home number; a section left with nothing becomes "none" with NO_ITEMS_AT_HOME_NOTE; a
 * "not tracked" or already-"none" section is returned untouched, so a gap never turns into a count. `homeNumber`
 * null/empty = All Homes = the input unchanged. The exports are built from what this returns, i.e. from what is on screen.
 */
export function filterGroupsByHome(groups, homeNumber) {
  const n = homeNumber == null ? "" : String(homeNumber).trim();
  if (!n) return groups || [];
  return (groups || []).map((g) => ({
    ...g,
    sections: g.sections.map((s) => {
      if (s.state !== "rows") return s;
      const items = s.items.filter((r) => String(r.home_number ?? "").trim() === n);
      return items.length ? { ...s, items } : { ...s, state: "none", note: NO_ITEMS_AT_HOME_NOTE, items: [] };
    }),
  }));
}

/** The text printed in a section header when it has nothing to list. */
export function sectionStatusText(section) {
  if (section.state === "not_tracked") return `${NOT_TRACKED_LABEL} - ${String(section.note || MISSING_SECTION_NOTE).replace(/\.$/, "")}`;
  if (section.state === "none") return `${NOTHING_FOUND_LABEL} - ${section.note}`;
  return `${section.items.length} to review`;
}

export function daysText(sectionId, days) {
  if (days === null || days === undefined || days === "") return "";
  const n = Number(days);
  const unit = Math.abs(n) === 1 ? "day" : "days";
  if (sectionId === "walkthroughs") return `${n} ${unit} past due`;
  if (sectionId === "tasks") return `${n} ${unit} late`;
  if (sectionId === "extensions") return `moved ${n} ${unit}`;
  return "";
}

export function homeText(r) {
  if (!r?.home_name && !r?.home_number) return "Home not recorded";
  return r.home_number ? `#${r.home_number} ${r.home_name || ""}`.trim() : r.home_name;
}

// ── export (from the rows on screen) ────────────────────────────────────────
export const OVERSEER_ACCOUNTABILITY_HEADERS = [
  "Overseer", "Section", "Status", "Home", "Item", "Date", "Days", "Bucket", "Outcome", "Reason", "Detail", "Note",
];

// A text cell that starts with = + - @ (or a tab / CR) is read as a formula by Excel and Sheets. Reasons are typed by
// overseers, so every text cell is made inert before it goes into a download.
export function safeCell(v) {
  if (typeof v !== "string") return v ?? "";
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/**
 * Headers + rows for CSV / Excel / PDF - the blocks currently on screen, in screen order. A section with no data
 * source yet prints one row that says "Not tracked yet" and why; a tracked section with nothing prints "Nothing found".
 */
export function toOverseerAccountabilityExport(groups) {
  const out = [];
  for (const g of groups || []) {
    for (const s of g.sections) {
      if (s.state === "rows") {
        for (const r of s.items) {
          out.push([
            g.name, s.label, "To review", homeText(r), r.item || "", r.item_date || "", r.days ?? "", r.bucket || "",
            r.outcome || "", r.reason || "", r.detail || "", "",
          ].map(safeCell));
        }
      } else {
        const status = s.state === "not_tracked" ? NOT_TRACKED_LABEL : NOTHING_FOUND_LABEL;
        out.push([g.name, s.label, status, "", "", "", "", "", "", "", "", s.note || ""].map(safeCell));
      }
    }
  }
  return { headers: OVERSEER_ACCOUNTABILITY_HEADERS, rows: out };
}
