// The 11 optional prescription / pharmacy / administration fields added to `medication` by migration 20261204010000.
// Pure: the Add and Edit forms in MARTab.jsx use these helpers so the field list lives in ONE place and MARTab.jsx stays small.
//
// NULL means "unknown" in the database. In the FORM a blank box is "" (text/date), an empty list (times) and unchecked (PRN).
// buildMedFieldsPayload turns blanks back into NULL, so a blank never reaches Postgres as "" (a date column rejects "").
//
// Edit lists its fields explicitly (see MedicationEditDialog), so a new column is saved ONLY if it appears in MED_EXTRA_KEYS here:
// medicationFields.test.js fails if this list and the migration's column list drift apart.
import { formatUsDate } from "@/lib/homeSince";

export const MED_INSTRUCTIONS_MAX = 1000; // the migration's medication_instructions_len_check
export const MED_REFILLS_MAX = 32767; // smallint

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
};

export const MED_EXTRA_KEYS = Object.keys(MED_EXTRA_DEFAULTS);

const TEXT_KEYS = ["prescription_number", "pharmacy", "quantity", "control_custody", "instructions"];
const DATE_KEYS = ["date_filled", "expiration_date"];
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
  for (const k of DATE_KEYS) out[k] = typeof m[k] === "string" ? m[k].slice(0, 10) : "";
  out.administration_times = cleanTimes(m.administration_times);
  out.prn = m.prn === true;
  out.prn_indication = m.prn_indication == null ? "" : String(m.prn_indication);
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
  const instructions = f.instructions == null ? "" : String(f.instructions);
  if (instructions.length > MED_INSTRUCTIONS_MAX) {
    errors.push(`Instructions can be at most ${MED_INSTRUCTIONS_MAX} characters (now ${instructions.length}).`);
  }
  for (const k of DATE_KEYS) {
    const v = f[k];
    if (v != null && v !== "" && !(typeof v === "string" && DATE_RE.test(v))) errors.push("Dates must be entered as a full date.");
  }
  const times = Array.isArray(f.administration_times) ? f.administration_times : [];
  if (times.some((t) => t != null && String(t).trim() !== "" && normalizeTime(t) === null)) {
    errors.push("Each administration time must be a valid time of day.");
  }
  return [...new Set(errors)];
}

/**
 * The columns to send to Medication.create / Medication.update for the new fields. ALL 11 keys are always present, blanks as null,
 * so an Edit that clears a box really clears it. Throws an Error with the plain-words message when the form is not acceptable
 * (the callers' mutations already show an Error's message in a toast).
 */
export function buildMedFieldsPayload(form) {
  const errors = medFieldsErrors(form);
  if (errors.length) throw new Error(errors.join(" "));
  const f = form || {};
  const text = (v) => {
    const s = v == null ? "" : String(v).trim();
    return s === "" ? null : s;
  };
  const refills = text(f.refills);
  const prn = f.prn === true;
  const out = {};
  for (const k of TEXT_KEYS) out[k] = text(f[k]);
  out.refills = refills === null ? null : Number(refills);
  for (const k of DATE_KEYS) out[k] = f[k] ? f[k] : null;
  out.administration_times = cleanTimes(f.administration_times);
  out.prn = prn;
  // The database allows an indication only when prn is true, so an unchecked PRN always clears it.
  out.prn_indication = prn ? text(f.prn_indication) : null;
  return out;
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
  push("Control / custody", text(m.control_custody));
  const times = cleanTimes(m.administration_times).map(formatTime12);
  if (times.length) push("Times", times.join(", "));
  if (m.prn === true) push("PRN", text(m.prn_indication) ? `As needed: ${text(m.prn_indication)}` : "As needed");
  push("Instructions", text(m.instructions));
  return rows;
}
