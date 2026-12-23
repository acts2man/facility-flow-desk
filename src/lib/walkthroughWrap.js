// The end of a walkthrough (owner decisions 2026-12-18): a Summary of every finding with who fixes it, then the caregiver list (each
// line has its own due date, Thursday unless she changes it), then Submit and Print.
// Who fixes it (owner rule 2026-12-18, clarified 14:56Z): a repair (category maintenance) offers Caregiver / I'll fix it / Leadership,
// and Leadership sends it to Maintenance (the Maintenance Primary), never the Home Director. Every other finding offers only Caregiver
// or I'll fix it, and BOTH make a task for the overseer: a caregiver line says the caregivers do it, but she is responsible.
// Pure functions, no React, no network. The database twin is walkthrough_set_fix_plan / walkthrough_submit
// (migration 20261218153500_walkthrough_fix_plan.sql).
import { isPerPerson, visibleRows } from "./walkthroughAnswers";
import { startingDue } from "./walkthroughFormDates";

export const FIX_CHOICES = [
  { value: "caregiver", label: "Caregiver" },
  { value: "self", label: "I'll fix it" },
  { value: "leadership", label: "Leadership" },
];
export const FIX_VALUES = FIX_CHOICES.map((c) => c.value);
export const isRepair = (f) => f?.category === "maintenance";
/** The choices one finding offers: a repair has all three (Leadership = Maintenance), anything else only Caregiver / I'll fix it. */
export const choicesFor = (f) => (isRepair(f) ? FIX_CHOICES : FIX_CHOICES.filter((c) => c.value !== "leadership"));
const PROBLEM = new Set(["needs_attention", "not_met"]);
/** Findings a caregiver can usually take care of start on Caregiver; the rest start on "I'll fix it". */
export const CAREGIVER_FIRST_CATEGORIES = ["cleaning", "resident_care", "safety"];
export const EXTRA_MAX = 30;
export const EXTRA_TEXT_MAX = 200;

/** Every item answered Needs attention or Not met, in the order the sections are on screen. Person rows count one each. */
export function findings(sections, answers) {
  const out = [];
  for (const s of sections || []) {
    for (const it of s.items || []) {
      if (isPerPerson(it)) {
        for (const r of visibleRows(answers, it.id)) {
          if (!PROBLEM.has(r.status)) continue;
          const name = String(r.resident_label || "").trim();
          if (!name) continue;
          out.push(entry(s, it, r, r.key, name));
        }
        continue;
      }
      const a = (answers || {})[it.id];
      if (a && PROBLEM.has(a.status)) out.push(entry(s, it, a, it.id, null));
    }
  }
  return out;
}
/**
 * A form's line reads like the task the database makes from it (walkthrough_submit, migration 20261218160500):
 * "Resident file: LIC 602 (Out of date)", "Caregiver file: CPR (Missing)". Every other item keeps its own label.
 */
const FORM_ISSUE_WORD = { missing: "Missing", out_of_date: "Out of date", worn: "Worn" };
export function findingLabel(it, a) {
  const code = String(it?.code || "");
  const kind = code.startsWith("F01-") ? "Resident file: " : code.startsWith("F02-") ? "Caregiver file: " : null;
  if (!kind) return it?.label || "";
  const issue = FORM_ISSUE_WORD[a?.form_issue];
  return `${kind}${it.label}${issue ? ` (${issue})` : ""}`;
}
function entry(s, it, a, key, name) {
  return {
    key, itemId: it.id, code: it.code || null, residentLabel: name, label: findingLabel(it, a), formIssue: a.form_issue || null, sectionLabel: s.label || s.section, section: s.section,
    category: it.category || null, status: a.status, note: String(a.note || "").trim(), urgent: !!a.urgent,
    maintenanceRoute: a.maintenance_route ?? null,
  };
}

/** Where the line belongs, for the screen and the printout: "Kitchen and Dining", "Resident Check · Candy". */
export function whereLabel(f) {
  return f.residentLabel ? `${f.sectionLabel} · ${f.residentLabel}` : f.sectionLabel;
}

/** The pick a finding starts on: a repair keeps the choice she made while walking; otherwise by kind of item. */
export function defaultFix(f) {
  if (isRepair(f)) return f.maintenanceRoute === "refer" ? "leadership" : "self";
  return CAREGIVER_FIRST_CATEGORIES.includes(f.category) ? "caregiver" : "self";
}

// ── Dates (Pacific calendar days, as YYYY-MM-DD strings) ─────────────────────────────────────────────────────────────
function parse(ymd) { const [y, m, d] = String(ymd).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); }
const pad = (n) => String(n).padStart(2, "0");
function fmt(dt) { return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`; }
export function addDays(ymd, n) { const d = parse(ymd); d.setUTCDate(d.getUTCDate() + n); return fmt(d); }
export function weekday(ymd) { return parse(ymd).getUTCDay(); }
/** The next date strictly after today that falls on that weekday (0 = Sunday ... 6 = Saturday). */
export function nextWeekday(todayYmd, dow) {
  let d = addDays(todayYmd, 1);
  while (weekday(d) !== dow) d = addDays(d, 1);
  return d;
}
/** Thursday unless she changes it (owner rule 2026-12-18): the next Thursday after today. */
export const defaultDue = (todayYmd) => nextWeekday(todayYmd, 4);
/** The quick choices: Tomorrow, Wed, Thu, Fri (each the next one after today). */
export function dueChoices(todayYmd) {
  return [
    { key: "tomorrow", label: "Tomorrow", date: addDays(todayYmd, 1) },
    { key: "wed", label: "Wed", date: nextWeekday(todayYmd, 3) },
    { key: "thu", label: "Thu", date: nextWeekday(todayYmd, 4) },
    { key: "fri", label: "Fri", date: nextWeekday(todayYmd, 5) },
  ];
}
/** The database accepts today to 60 days out. */
export function dueOk(todayYmd, ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ""))) return false;
  return ymd >= todayYmd && ymd <= addDays(todayYmd, 60);
}
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Thursday, Dec 24" (+ " (tomorrow)" when it is). */
export function dueTitle(todayYmd, ymd) {
  const d = parse(ymd);
  const base = `${DAY_NAMES[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return ymd === addDays(todayYmd, 1) ? `${base} (tomorrow)` : base;
}
/** The walkthrough's date for the printout: "Friday, Dec 18, 2026". */
export function fmtWalkDate(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ""))) return "";
  const d = parse(ymd);
  return `${DAY_NAMES[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
/** Short label for a due-date button: the quick choice's name, else "Dec 30". */
export function dueShort(todayYmd, ymd) {
  const hit = dueChoices(todayYmd).find((c) => c.date === ymd);
  if (hit) return hit.label;
  const d = parse(ymd);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// ── The plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * picks: { [finding key]: { fix_by?, due? } }. listDue: the whole list's day. A finding's own due wins over the list's.
 * todayYmd (optional): the walkthrough's date; gives a 602 / 603A / 625 its 2-week starting due date (startingDue).
 * Returns every finding with its effective pick.
 */
export function resolvePicks(list, picks, listDue, todayYmd = null) {
  return (list || []).map((f) => {
    const p = (picks || {})[f.key] || {};
    const allowed = choicesFor(f).map((c) => c.value);
    const fixBy = allowed.includes(p.fix_by) ? p.fix_by : defaultFix(f);
    // A 602 / 603A / 625 starts 2 weeks out (owner rule 2026-12-18) until she picks another day.
    const ownDue = p.due || startingDue(f.code, todayYmd) || null;
    return { ...f, fixBy, ownDue, due: fixBy === "leadership" ? null : (ownDue || listDue || null) };
  });
}
/** What walkthrough_set_fix_plan takes. A caregiver line always carries its date; "I'll fix it" only when she picked one. */
export function buildPlan(resolved) {
  return (resolved || []).map((f) => ({
    item_id: f.itemId,
    resident_label: f.residentLabel || null,
    fix_by: f.fixBy,
    due_date: f.fixBy === "caregiver" ? f.due : f.fixBy === "self" ? f.ownDue : null,
  }));
}
/** Her own lines, cleaned: blank ones dropped, long ones cut, at most EXTRA_MAX. */
export function cleanExtras(extras, listDue) {
  return (extras || [])
    .map((e) => ({ text: String(e?.text || "").trim().slice(0, EXTRA_TEXT_MAX), due_date: e?.due || listDue || null }))
    .filter((e) => e.text)
    .slice(0, EXTRA_MAX);
}
/** The printed caregiver list: one row per line, soonest due first. */
export function caregiverRows(resolved, extras, listDue) {
  const rows = (resolved || []).filter((f) => f.fixBy === "caregiver")
    .map((f) => ({ key: f.key, where: whereLabel(f), task: f.label, note: f.note, due: f.due }));
  cleanExtras(extras, listDue).forEach((e, i) => rows.push({ key: `extra-${i}`, where: "Added", task: e.text, note: "", due: e.due_date }));
  return rows;
}
/** Group the printed list by due date, soonest first (owner rule 2026-12-18). */
export function printGroups(todayYmd, rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = r.due || "";
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return [...by.entries()].sort(([a], [b]) => (a || "9999").localeCompare(b || "9999"))
    .map(([due, list]) => ({ due, title: due ? `Due ${dueTitle(todayYmd, due)}` : "No due date", rows: list }));
}
/** Counts for the Summary header. */
export function wrapCounts(resolved) {
  const c = { not_met: 0, needs_attention: 0, caregiver: 0, self: 0, leadership: 0 };
  for (const f of resolved || []) { c[f.status] += 1; c[f.fixBy] += 1; }
  return c;
}
