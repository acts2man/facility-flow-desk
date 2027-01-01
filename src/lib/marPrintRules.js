// Pure rules for the three printouts made from a resident's MAR: the monthly MAR grid, the PRN log and the LIC 622.
// No network, no clock, no jsPDF: marPdf.js draws what these functions hand it, and marPrint.test.js pins the rules.
//
// Owner rules (2026-12): the printed layouts and the MAR codes (WR, HP, R, H) are the paper forms as they are; no company name
// is printed on any of them; the LIC 622 "Admission Date" is the date the resident arrived at their CURRENT home (homeSince.js),
// and is left BLANK, never guessed, when that cannot be worked out.
import { formatTime12, normalizeTime, formatDays } from "@/lib/medicationFields";
import { formatUsDate } from "@/lib/homeSince";

export const MAR_CODES = [
  ["WR", "Waiting for Refill"],
  ["HP", "Hospitalization"],
  ["R", "Refused"],
  ["H", "HOLD by Dr's Authorization"],
];
export const MAR_REASON_CODES = [
  "1 = Home", "2 = Work/ADT", "3 = ER/Hospital", "4 = Refused",
  "5 = Medication not available - explain", "6 = Held by MD - explain", "7 = Other - explain",
];
export const MAR_MEDS_PER_PAGE_MIN = 1;

const BRACKET_RE = /\(([^()]*)\)\s*$/;

/** "Twice daily (8AM, 5PM)" -> { text: "Twice daily", times: ["8AM","5PM"] }. "(PRN)" is not a time. */
export function splitFrequency(frequency) {
  const raw = frequency == null ? "" : String(frequency).trim();
  const m = BRACKET_RE.exec(raw);
  if (!m) return { text: raw, times: [], prnMarker: false };
  const inner = m[1].trim();
  const text = raw.slice(0, m.index).trim();
  if (/^prn$/i.test(inner)) return { text, times: [], prnMarker: true };
  const times = inner.split(/[,;]/).map((t) => t.trim()).filter(Boolean);
  return { text, times, prnMarker: false };
}

export function isPrn(med) {
  if (med && med.prn === true) return true;
  return splitFrequency(med && med.frequency).prnMarker;
}

/** Times to print in the Time column: the saved administration times, else the ones typed in brackets in Frequency. */
export function medTimes(med) {
  const saved = Array.isArray(med && med.administration_times) ? med.administration_times : [];
  const clean = saved.map((t) => normalizeTime(t)).filter(Boolean).sort().map(formatTime12);
  if (clean.length) return clean;
  return splitFrequency(med && med.frequency).times;
}

/** Active medications only; a supply (test strips, needles) is not a medication and is left off all three forms. */
export function printableMeds(meds) {
  return (Array.isArray(meds) ? meds : [])
    .filter((m) => m && m.status !== "discontinued" && m.is_supply !== true)
    .sort((a, b) => String(a.medication_name || "").localeCompare(String(b.medication_name || "")));
}

/** The text of one MAR block (Name / Dose / Instruction) and its time list. */
export function marBlock(med) {
  const { text } = splitFrequency(med.frequency);
  const instruction = [];
  if (text) instruction.push(text);
  const days = formatDays(med.days_of_week);
  if (days) instruction.push(`Only on ${days}`);
  if (med.instructions) instruction.push(String(med.instructions).trim());
  if (med.duration_note) instruction.push(String(med.duration_note).trim());
  const lastDay = effectiveEndDate(med);
  if (lastDay && !med.end_date) instruction.push(`Last day ${lastDay.slice(5, 7)}/${lastDay.slice(8, 10)}/${lastDay.slice(0, 4)}`);
  if (med.sliding_scale_meals) instruction.push(`Scale with meals: ${String(med.sliding_scale_meals).trim()}`);
  if (med.sliding_scale_bedtime) instruction.push(`Scale at bedtime: ${String(med.sliding_scale_bedtime).trim()}`);
  if (med.needs_clarification === true) instruction.push("CALL PRESCRIBER / PHARMACY BEFORE GIVING" + (med.clarification_note ? `: ${String(med.clarification_note).trim()}` : ""));
  const dose = [med.dosage, med.route && med.route !== "oral" ? med.route : ""].filter(Boolean).join(" ");
  return { name: String(med.medication_name || ""), dose, instruction: instruction.join(". "), times: medTimes(med), flagged: med.needs_clarification === true };
}

/** 1 = Monday .. 7 = Sunday for a calendar date, by UTC arithmetic (no local time zone). */
export function isoWeekday(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return d === 0 ? 7 : d;
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n) => String(n).padStart(2, "0");

/** Row order on the MAR (default, easy to change): scheduled medications A to Z, then PRN medications A to Z at the end.
 *  The meeting left alphabetical vs list order open; set "list" to keep the order the medications were entered. */
export const MAR_ROW_ORDER = "alphabetical";

/** Scheduled medications first, PRN last, each group in MAR_ROW_ORDER. */
export function marOrdered(meds, order = MAR_ROW_ORDER) {
  const list = printableMeds(meds);
  const byList = (a, b) => String(a.created_at || "").localeCompare(String(b.created_at || ""));
  const sorted = order === "list" ? [...list].sort(byList) : list;
  return [...sorted.filter((m) => !isPrn(m)), ...sorted.filter((m) => isPrn(m))];
}

const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const addDaysIso = (iso, n) => {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return isoOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};
const weekdayOfIso = (iso) => { const [y, m, d] = iso.split("-").map(Number); return isoWeekday(y, m, d); };
export const WEEKDAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The seven-day sheets that cover one month, starting on the 1st (default; the last sheet runs past the month end and those days
 * are shaded). `fromIso` = a change took effect that day: sheets that end before it are left out and earlier days are shaded, so
 * only the remaining sheets are replaced. Each date: { iso, label ("Mon"), short ("Jan 4"), outside (past the month end / before fromIso) }.
 */
export function weekSheets(year, month, { fromIso = "" } = {}) {
  const last = daysInMonth(year, month);
  const first = isoOf(year, month, 1);
  const lastIso = isoOf(year, month, last);
  const sheets = [];
  for (let start = 1; start <= last; start += 7) {
    const dates = [];
    for (let i = 0; i < 7; i += 1) {
      const iso = addDaysIso(first, start - 1 + i);
      const [yy, mm, dd] = iso.split("-").map(Number);
      dates.push({ iso, label: WEEKDAY_ABBR[weekdayOfIso(iso) - 1], short: `${MONTH_ABBR[mm - 1]} ${dd}`, outside: iso > lastIso || (fromIso !== "" && iso < fromIso) });
    }
    if (fromIso && dates[6].iso < fromIso) continue;
    sheets.push({ dates });
  }
  return sheets;
}


/** The last day a medication is given: its end date, else (when the note starts with "N days" and there is a start date) N calendar
 *  days counting the start date as day 1. Null = no end. The sheet prints the derived end in the instruction so a person can see it. */
export function effectiveEndDate(med) {
  const end = typeof med.end_date === "string" ? med.end_date.slice(0, 10) : "";
  if (end) return end;
  const start = typeof med.start_date === "string" ? med.start_date.slice(0, 10) : "";
  const m = String(med.duration_note || "").trim().match(/^(\d{1,3})\s*days?\b/i);
  if (!start || !m || Number(m[1]) < 1) return null;
  return addDaysIso(start, Number(m[1]) - 1);
}

/** Which of a sheet's dates a medication is NOT given on: outside the sheet, before its start / after its end date, or a weekday
 *  it is not scheduled for. Returns a Set of ISO dates. */
export function greyedDates(med, dates) {
  const out = new Set();
  const allowed = Array.isArray(med.days_of_week) && med.days_of_week.length > 0 && med.days_of_week.length < 7 ? new Set(med.days_of_week.map(Number)) : null;
  const start = typeof med.start_date === "string" ? med.start_date.slice(0, 10) : "";
  const end = effectiveEndDate(med) || "";
  dates.forEach((d) => {
    if (d.outside) out.add(d.iso);
    else if (start && d.iso < start) out.add(d.iso);
    else if (end && d.iso > end) out.add(d.iso);
    else if (allowed && !isPrn(med) && !allowed.has(weekdayOfIso(d.iso))) out.add(d.iso);
  });
  return out;
}

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Last, First" splitting is the caller's job; this prints "Last First" for the LIC 622 name box. */
export function lic622Rows(meds, { residentPharmacy = "" } = {}) {
  return printableMeds(meds).map((m) => {
    const { text } = splitFrequency(m.frequency);
    const strength = [m.dosage, m.quantity].filter(Boolean).join(" / ");
    const instr = [text, m.control_custody, m.instructions].filter(Boolean).join(". ");
    return {
      name: String(m.medication_name || ""),
      strength,
      instructions: instr,
      expiration: formatUsDate(m.expiration_date),
      filled: formatUsDate(m.date_filled),
      started: formatUsDate(m.start_date),
      physician: String(m.prescribing_physician || ""),
      rx: String(m.prescription_number || ""),
      refills: m.refills == null ? "" : String(m.refills),
      pharmacy: String(m.pharmacy || residentPharmacy || ""),
      flagged: m.needs_clarification === true,
    };
  });
}

/** A facility name for a printout: the UI's "#23 " prefix is never printed (CLAUDE.md rule 8). */
export function cleanFacilityName(name) {
  return String(name || "").replace(/^#\d+\s*/, "").trim();
}

/** Warnings to show before a print, in plain words. [] = nothing to warn about. */
export function printWarnings({ meds, admission }) {
  const w = [];
  const list = printableMeds(meds);
  if (list.some((m) => m.needs_clarification === true)) w.push("Some lines are flagged \"call prescriber or pharmacy\". They print with that note; nothing is decided for you.");
  if (admission && admission.date == null) {
    const why = {
      no_active_assignment: "the resident has no active placement",
      active_assignment_has_no_home: "the placement has no home",
      active_assignment_missing_start_date: "the placement has no start date",
    }[admission.reason] || "it cannot be worked out";
    w.push(`LIC 622 Admission Date is blank because ${why}.`);
  } else if (admission && admission.ambiguous) {
    w.push("This resident has more than one active placement; check the Admission Date.");
  }
  return w;
}
