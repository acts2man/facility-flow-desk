// Walkthrough timing report (Care Home Reports > "Walkthrough timing") - pure rules, no imports.
//
// Every fact comes from public.walkthrough_timing_report(p_week_start, p_weeks): one row per guided visit with its
// minutes, its pauses and stops (each with reason, start, end and minutes) and its step times. This file only counts
// and averages what came back, so the screen and the CSV / Excel / PDF exports are built from the same numbers.
//
// Roles: the SAME list as public.can_view_walkthrough_timing() (its /* timing_roles */ array) and the "walkthrough_timing"
// entry in careHomeReports.js. walkthroughTiming.test.js fails if the three drift.
export const WALKTHROUGH_TIMING_ROLES = ["executive_director", "app_manager", "home_director", "compliance_manager"];

export const DEFAULT_WEEKS = 8;
export const MAX_WEEKS = 26;

export function walkthroughTimingRpcArgs(week, weeks = DEFAULT_WEEKS) {
  const n = Math.min(Math.max(Number.parseInt(weeks, 10) || DEFAULT_WEEKS, 1), MAX_WEEKS);
  return { p_week_start: week || null, p_weeks: n };
}

export function walkthroughTimingQueryKey(week, weeks = DEFAULT_WEEKS) {
  const a = walkthroughTimingRpcArgs(week, weeks);
  return ["walkthrough-timing", a.p_week_start, a.p_weeks];
}

const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const avg = (xs) => (xs.length ? sum(xs) / xs.length : null);

/** The visits, narrowed to one home number when the page's Home picker chose one. */
export function visitsForHome(report, homeNumber) {
  const visits = Array.isArray(report?.visits) ? report.visits : [];
  if (!homeNumber) return visits;
  return visits.filter((v) => String(v.home_number ?? "") === String(homeNumber));
}

/** One row per overseer per week: visits, minutes, over-time count, pauses and stops, and the average minutes per step. */
export function summarizeByWeek(visits, steps = []) {
  const stepNos = (steps.length ? steps.map((s) => s.step_no) : [1, 2, 3, 4, 5]).map(Number);
  const groups = new Map();
  for (const v of visits || []) {
    const key = `${v.overseer_id}|${v.week_start}`;
    if (!groups.has(key)) groups.set(key, { overseer_id: v.overseer_id, overseer_name: v.overseer_name || "Unknown", week_start: v.week_start, visits: [] });
    groups.get(key).visits.push(v);
  }
  const rows = [];
  for (const g of groups.values()) {
    const vs = g.visits;
    const active = vs.filter((v) => v.checked_out && num(v.active_minutes) !== null).map((v) => num(v.active_minutes));
    const ints = vs.flatMap((v) => v.interruptions || []);
    const pauses = ints.filter((i) => i.kind === "pause");
    const stops = ints.filter((i) => i.kind === "stop");
    const mins = (list) => round1(sum(list.map((i) => num(i.minutes)).filter((m) => m !== null)));
    const stepAvg = {};
    for (const n of stepNos) {
      const ms = vs.flatMap((v) => (v.steps || []).filter((s) => Number(s.step_no) === n)).map((s) => num(s.minutes)).filter((m) => m !== null);
      stepAvg[n] = round1(avg(ms));
    }
    rows.push({
      overseer_id: g.overseer_id,
      overseer_name: g.overseer_name,
      week_start: g.week_start,
      visits: vs.length,
      checked_out: vs.filter((v) => v.checked_out).length,
      active_total: round1(active.length ? sum(active) : null),
      active_avg: round1(avg(active)),
      over: vs.filter((v) => v.over).length,
      pauses: pauses.length,
      pause_minutes: mins(pauses),
      stops: stops.length,
      stop_minutes: mins(stops),
      still_open: ints.filter((i) => i.open).length,
      step_avg: stepAvg,
    });
  }
  rows.sort((a, b) => a.overseer_name.localeCompare(b.overseer_name) || String(b.week_start).localeCompare(String(a.week_start)));
  return rows;
}

/** How often each reason was given, by kind (pause / stop / over time), most common first. */
export function reasonTally(visits) {
  const m = new Map();
  const add = (kind, reason, minutes) => {
    const key = `${kind}|${reason || "No reason"}`;
    if (!m.has(key)) m.set(key, { kind, reason: reason || "No reason", count: 0, minutes: 0 });
    const r = m.get(key);
    r.count += 1;
    if (minutes !== null) r.minutes += minutes;
  };
  for (const v of visits || []) {
    for (const i of v.interruptions || []) add(i.kind, i.reason, num(i.minutes));
    if (v.over) add("over", String(v.over_reason || "").split(" - ")[0] || null, null);
  }
  return [...m.values()].map((r) => ({ ...r, minutes: round1(r.minutes) }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.reason.localeCompare(b.reason));
}

/** Every pause and stop as its own row, newest first. */
export function interruptionRows(visits) {
  const rows = [];
  for (const v of visits || []) {
    for (const i of v.interruptions || []) {
      rows.push({
        overseer_name: v.overseer_name, visit_date: v.visit_date, home_number: v.home_number, home_name: v.home_name,
        kind: i.kind, reason: i.reason, reason_text: i.reason_text, started_at: i.started_at, ended_at: i.ended_at,
        minutes: num(i.minutes), open: !!i.open, start_photo: !!i.start_photo, end_photo: !!i.end_photo, makeup_task: !!i.makeup_task,
      });
    }
  }
  return rows.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
}

export function minutesText(m) {
  const n = num(m);
  if (n === null) return "-";
  if (n < 60) return `${round1(n)} min`;
  const h = Math.floor(n / 60);
  const r = Math.round(n - h * 60);
  return r ? `${h} h ${r} min` : `${h} h`;
}

export function kindLabel(kind) {
  return kind === "stop" ? "Stop" : kind === "pause" ? "Pause" : kind === "over" ? "Over time" : kind;
}

export function clockTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
}

export function shortDay(d) {
  if (!d) return "";
  const [y, mo, da] = String(d).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, da)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

/** The weekly summary as one table for CSV / Excel / PDF. */
export function toWalkthroughTimingExport(rows, steps = []) {
  const stepList = steps.length ? steps : [1, 2, 3, 4, 5].map((n) => ({ step_no: n, title: `Step ${n}` }));
  const headers = ["Overseer", "Week of", "Visits", "Checked out", "Minutes on site (total)", "Minutes on site (average)", "Over time",
    "Pauses", "Pause minutes", "Stops", "Stop minutes", "Still open", ...stepList.map((s) => `Avg ${s.title} (min)`)];
  const body = rows.map((r) => [r.overseer_name, r.week_start, r.visits, r.checked_out, r.active_total ?? "", r.active_avg ?? "", r.over,
    r.pauses, r.pause_minutes ?? "", r.stops, r.stop_minutes ?? "", r.still_open, ...stepList.map((s) => r.step_avg?.[s.step_no] ?? "")]);
  return { headers, rows: body };
}
