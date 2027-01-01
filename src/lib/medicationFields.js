// The 11 optional prescription / pharmacy / administration fields added to `medication` by migration 20270104160000 (19 columns: prescription / LIC 622, discharge-list dose types, needs-a-call flag).
// Pure: the Add and Edit forms in MARTab.jsx use these helpers so the field list lives in ONE place and MARTab.jsx stays small.
//
// NULL means "unknown" in the database. In the FORM a blank box is "" (text/date), an empty list (times) and unchecked (PRN).
//
// DEPLOY ORDER: this screen can go live BEFORE the migration that adds the columns (CLAUDE.md section 11: "the frontend can be live
// before or after the migration lands"), and PostgREST rejects a whole write that names a column that does not exist. So the payload
// carries a new key ONLY when it has something to say:
//   - the form has a value for it (text, a number, a date, a time list, PRN ticked), OR
//   - the row ALREADY held a value for it (so the user can still clear it: that key is sent as null / [] / false).
// A blank box on a row that never had a value sends nothing. A medication saved with only the old fields therefore writes exactly the
// columns it wrote before this change, and an old row (NULL, or no such column yet) stays NULL (unknown) instead of being stamped.
// Typing a value into a new field before the migration is applied still fails, with the database's own message.
//
// Edit lists its fields explicitly (see MedicationEditDialog), so a new column is saved ONLY if it appears in MED_EXTRA_KEYS here:
// medicationFields.test.js fails if this list and the migration's column list drift apart.
import { formatUsDate } from "@/lib/homeSince";

export const MED_INSTRUCTIONS_MAX = 1000; // the migration's medication_instructions_len_check
export const MED_REFILLS_MAX = 32767; // smallint
export const MED_DAYS_SUPPLY_MAX = 1000; // the migration's medication_days_supply_check

export const MED_EXTRA_DEFAULTS = {
  prescription_number: "",
  refills: "",
  pharmacy: "",
  date_filled: "",
  expiration_date: "",
  quantity: "",
  control_custody: "",
  administration_times: [],
  instructions: "",
  prn: false,
  prn_indication: "",
  sliding_scale_meals: "",
  sliding_scale_bedtime: "",
  days_of_week: [],
  duration_note: "",
  is_supply: false,
  change_status: "",
  needs_clarification: false,
  clarification_note: "",
  bottle_start_date: "",
  days_supply: "",
};

export const MED_SCALE_MAX = 1000;
export const MED_DURATION_MAX = 300;
export const MED_CLARIFICATION_MAX = 500;
export const CHANGE_STATUSES = ["new", "changed", "unchanged"];
export const CHANGE_STATUS_LABELS = { new: "New", changed: "Changed", unchanged: "Unchanged" };
export const WEEKDAYS = [
  { n: 1, short: "Mon", long: "Monday" }, { n: 2, short: "Tue", long: "Tuesday" }, { n: 3, short: "Wed", long: "Wednesday" },
  { n: 4, short: "Thu", long: "Thursday" }, { n: 5, short: "Fri", long: "Friday" }, { n: 6, short: "Sat", long: "Saturday" },
  { n: 7, short: "Sun", long: "Sunday" },
];

function cleanDays(list) {
  const out = new Set();
  for (const d of Array.isArray(list) ? list : []) {
    const n = Number(d);
    if (Number.isInteger(n) && n >= 1 && n <= 7) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** [2,4,6,7] -> "Tue, Thu, Sat, Sun". Empty or every day -> "" (no restriction to show). */
export function formatDays(list) {
  const days = cleanDays(list);
  if (days.length === 0 || days.length === 7) return "";
  return days.map((n) => WEEKDAYS[n - 1].short).join(", ");
}

export const MED_EXTRA_KEYS = Object.keys(MED_EXTRA_DEFAULTS);

const TEXT_KEYS = ["prescription_number", "pharmacy", "quantity", "control_custody", "instructions", "sliding_scale_meals", "sliding_scale_bedtime", "duration_note", "clarification_note"];
const DATE_KEYS = ["date_filled", "expiration_date", "bottle_start_date"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** 'HH:MM' or 'HH:MM:SS' -> 'HH:MM' (or 'HH:MM:SS' when the seconds are not zero); anything else -> null. */
export function normalizeTime(t) {
  if (typeof t !== "string") return null;
  const m = TIME_RE.exec(t.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] === undefined ? 0 : Number(m[3]);
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return ss === 0 ? `${m[1]}:${m[2]}` : `${m[1]}:${m[2]}:${m[3]}`;
}

/** '20:30' -> '8:30 PM'. Not a time -> ''. */
export function formatTime12(t) {
  const n = normalizeTime(t);
  if (!n) return "";
  const hh = Number(n.slice(0, 2));
  const suffix = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${n.slice(3, 5)} ${suffix}`;
}

function cleanTimes(list) {
  const out = new Set();
  for (const t of Array.isArray(list) ? list : []) {
    const n = normalizeTime(t);
    if (n) out.add(n);
  }
  return [...out].sort();
}

/** Form state for the new fields from a medication row (Edit pre-fill). Old rows hold NULL and read as blank. */
export function medFieldsFromRow(med) {
  const m = med || {};
  const out = {};
  for (const k of TEXT_KEYS) out[k] = m[k] == null ? "" : String(m[k]);
  out.refills = m.refills == null ? "" : String(m.refills);
  out.days_supply = m.days_supply == null ? "" : String(m.days_supply);
  for (const k of DATE_KEYS) out[k] = typeof m[k] === "string" ? m[k].slice(0, 10) : "";
  out.administration_times = cleanTimes(m.administration_times);
  out.prn = m.prn === true;
  out.prn_indication = m.prn_indication == null ? "" : String(m.prn_indication);
  out.days_of_week = cleanDays(m.days_of_week);
  out.is_supply = m.is_supply === true;
  out.change_status = CHANGE_STATUSES.includes(m.change_status) ? m.change_status : "";
  out.needs_clarification = m.needs_clarification === true;
  return out;
}

/** Plain-words problems with the new fields in a form. [] means the form is acceptable. */
export function medFieldsErrors(form) {
  const f = form || {};
  const errors = [];
  const refills = f.refills == null ? "" : String(f.refills).trim();
  if (refills !== "" && !(/^\d+$/.test(refills) && Number(refills) <= MED_REFILLS_MAX)) {
    errors.push(`Refills must be a whole number from 0 to ${MED_REFILLS_MAX}.`);
  }
  const supply = f.days_supply == null ? "" : String(f.days_supply).trim();
  if (supply !== "" && !(/^\d+$/.test(supply) && Number(supply) >= 1 && Number(supply) <= MED_DAYS_SUPPLY_MAX)) {
    errors.push(`Days of supply must be a whole number from 1 to ${MED_DAYS_SUPPLY_MAX}.`);
  }
  const instructions = f.instructions == null ? "" : String(f.instructions);
  if (instructions.length > MED_INSTRUCTIONS_MAX) {
    errors.push(`Instructions can be at most ${MED_INSTRUCTIONS_MAX} characters (now ${instructions.length}).`);
  }
  for (const k of DATE_KEYS) {
    const v = f[k];
    if (v != null && v !== "" && !(typeof v === "string" && DATE_RE.test(v))) errors.push("Dates must be entered as a full date.");
  }
  for (const [k, max, label] of [["sliding_scale_meals", MED_SCALE_MAX, "The meal scale"], ["sliding_scale_bedtime", MED_SCALE_MAX, "The bedtime scale"], ["duration_note", MED_DURATION_MAX, "Duration"], ["clarification_note", MED_CLARIFICATION_MAX, "The question for the prescriber"]]) {
    const v = f[k] == null ? "" : String(f[k]);
    if (v.length > max) errors.push(`${label} can be at most ${max} characters (now ${v.length}).`);
  }
  if (f.change_status != null && f.change_status !== "" && !CHANGE_STATUSES.includes(f.change_status)) errors.push("Status must be New, Changed or Unchanged.");
  const times = Array.isArray(f.administration_times) ? f.administration_times : [];
  if (times.some((t) => t != null && String(t).trim() !== "" && normalizeTime(t) === null)) {
    errors.push("Each administration time must be a valid time of day.");
  }
  return [...new Set(errors)];
}

// A value worth writing: not null/undefined/blank, not false, not an empty list. (0 refills IS a value.)
function present(v) {
  if (v === null || v === undefined || v === "" || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** `form` without the 11 new keys. Add spreads the whole form into the insert, so this keeps the blank new keys out of it. */
export function omitMedExtras(form) {
  const out = { ...(form || {}) };
  for (const k of MED_EXTRA_KEYS) delete out[k];
  return out;
}

/**
 * The new-field columns to send to Medication.create / Medication.update. Only keys that have a value, or that the row already held
 * (`original`, the medication row Edit opened; omit it on Add), are present, so a save that touches none of the new fields names none
 * of the new columns (see DEPLOY ORDER above). Values are normalised: blanks are null, times are sorted and unique, an unticked PRN
 * clears its indication. Throws an Error with a plain-words message when the form is not acceptable (the callers' mutations already
 * show an Error's message in a toast).
 */
export function buildMedFieldsPayload(form, original) {
  const errors = medFieldsErrors(form);
  if (errors.length) throw new Error(errors.join(" "));
  const f = form || {};
  const text = (v) => {
    const s = v == null ? "" : String(v).trim();
    return s === "" ? null : s;
  };
  const refills = text(f.refills);
  const prn = f.prn === true;
  const full = {};
  for (const k of TEXT_KEYS) full[k] = text(f[k]);
  full.refills = refills === null ? null : Number(refills);
  const supplyText = text(f.days_supply);
  full.days_supply = supplyText === null ? null : Number(supplyText);
  for (const k of DATE_KEYS) full[k] = f[k] ? f[k] : null;
  full.administration_times = cleanTimes(f.administration_times);
  full.prn = prn;
  // The database allows an indication only when prn is true, so an unchecked PRN always clears it.
  full.prn_indication = prn ? text(f.prn_indication) : null;
  const days = cleanDays(f.days_of_week);
  full.days_of_week = days.length === 0 || days.length === 7 ? null : days; // every day = no restriction = NULL
  full.is_supply = f.is_supply === true;
  full.change_status = CHANGE_STATUSES.includes(f.change_status) ? f.change_status : null;
  full.needs_clarification = f.needs_clarification === true;
  // The database allows a note only while the flag is on, so un-flagging clears it.
  full.clarification_note = full.needs_clarification ? full.clarification_note : null;

  const out = {};
  for (const k of MED_EXTRA_KEYS) {
    if (present(full[k]) || present(original ? original[k] : undefined)) out[k] = full[k];
  }
  return out;
}

/** The row a new medication is created with (Add Medication and "add from a bottle photo" both use it). Blank dates are null, not "". */
export function newMedicationRow(form, residentId) {
  return { ...omitMedExtras(form), ...buildMedFieldsPayload(form), resident_id: residentId, start_date: form.start_date || null, end_date: form.end_date || null };
}

/**
 * Label/value pairs for the medication row display. Only what has a value is listed, so an old row (all NULL) lists nothing.
 * Dates print MM/DD/YYYY by string surgery (no time-zone shift).
 */
export function medDetailRows(med) {
  const m = med || {};
  const rows = [];
  const push = (label, value) => {
    if (value !== null && value !== undefined && String(value).trim() !== "") rows.push({ label, value: String(value) });
  };
  const text = (v) => (v == null ? "" : String(v).trim());
  push("Rx #", text(m.prescription_number));
  if (m.refills != null) push("Refills", m.refills);
  push("Pharmacy", text(m.pharmacy));
  push("Date filled", formatUsDate(m.date_filled));
  push("Expires", formatUsDate(m.expiration_date));
  push("Quantity", text(m.quantity));
  push("Bottle started", formatUsDate(m.bottle_start_date));
  if (m.days_supply != null) push("Days of supply", m.days_supply);
  push("Control / custody", text(m.control_custody));
  const times = cleanTimes(m.administration_times).map(formatTime12);
  if (times.length) push("Times", times.join(", "));
  push("Status", CHANGE_STATUS_LABELS[m.change_status] || "");
  push("Only on", formatDays(m.days_of_week));
  push("Duration", text(m.duration_note));
  if (m.is_supply === true) push("Supply", "Not a drug (supply)");
  push("Scale with meals", text(m.sliding_scale_meals));
  push("Scale at bedtime", text(m.sliding_scale_bedtime));
  if (m.needs_clarification === true) push("CALL PRESCRIBER / PHARMACY", text(m.clarification_note) || "Needs clarification");
  if (m.prn === true) push("PRN", text(m.prn_indication) ? `As needed: ${text(m.prn_indication)}` : "As needed");
  push("Instructions", text(m.instructions));
  return rows;
}
