// LIC 624 - Unusual Incident/Injury Report (CDSS form, rev. 4/99): rules for the generator. Pure, no imports of
// components. The CRM fills what it knows (home, resident, dates, type, the saved description) and leaves the rest
// blank for a person. Nothing is sent to licensing from here.
// Box and line positions are read from the official form's own fields (public/forms/lic624.pdf, page 0 and 1);
// lic624.test.js pins them against the PDF.

// [x, y, w, h] in PDF points, origin bottom-left.
export const TYPE_BOXES = Object.freeze({
  unauthorized_absence: [18, 478, 11, 11],
  aggressive_self: [18, 466, 11, 11],
  aggressive_client: [18, 455, 11, 11],
  aggressive_staff: [18, 443, 11, 11],
  aggressive_family: [18, 431, 11, 11],
  violation_of_rights: [18, 419, 11, 11],
  abuse_sexual: [162, 468, 11, 11],
  abuse_physical: [162, 455, 11, 11],
  abuse_psychological: [162, 442, 11, 11],
  abuse_financial: [162, 431, 11, 11],
  abuse_neglect: [162, 419, 11, 11],
  rape: [270, 478, 11, 11],
  pregnancy: [270, 466, 11, 11],
  suicide_attempt: [270, 453, 11, 11],
  other_a: [270, 441, 11, 11],
  injury_accident: [354, 479, 11, 11],
  injury_unknown: [354, 467, 11, 11],
  injury_client: [354, 454, 11, 11],
  injury_behavior: [354, 442, 11, 11],
  epidemic: [354, 430, 11, 11],
  hospitalization: [354, 419, 11, 11],
  medical_emergency: [486, 478, 11, 11],
  other_sexual: [486, 466, 11, 11],
  theft: [486, 453, 11, 11],
  fire: [486, 441, 11, 11],
  property_damage: [486, 429, 11, 11],
  other_explain: [486, 418, 11, 11],
});

export const TYPE_LABELS = Object.freeze({
  unauthorized_absence: "Unauthorized Absence",
  aggressive_self: "Aggressive Act/Self",
  aggressive_client: "Aggressive Act/Another Client",
  aggressive_staff: "Aggressive Act/Staff",
  aggressive_family: "Aggressive Act/Family, Visitors",
  violation_of_rights: "Alleged Violation of Rights",
  abuse_sexual: "Alleged Client Abuse - Sexual",
  abuse_physical: "Alleged Client Abuse - Physical",
  abuse_psychological: "Alleged Client Abuse - Psychological",
  abuse_financial: "Alleged Client Abuse - Financial",
  abuse_neglect: "Alleged Client Abuse - Neglect",
  rape: "Rape",
  pregnancy: "Pregnancy",
  suicide_attempt: "Suicide Attempt",
  other_a: "Other (middle column)",
  injury_accident: "Injury-Accident",
  injury_unknown: "Injury-Unknown Origin",
  injury_client: "Injury-From another Client",
  injury_behavior: "Injury-From behavior episode",
  epidemic: "Epidemic Outbreak",
  hospitalization: "Hospitalization",
  medical_emergency: "Medical Emergency",
  other_sexual: "Other Sexual Incident",
  theft: "Theft",
  fire: "Fire",
  property_damage: "Property Damage",
  other_explain: "Other (explain)",
});

// Ticks offered in the generator, in form order.
export const TYPE_KEYS = Object.freeze(Object.keys(TYPE_BOXES));

/**
 * Which LIC 624 box a CRM incident type points to. Only an unambiguous match is ticked; "behavioral",
 * "medication" and a plain "other" have several possible boxes, so they return [] and a person picks.
 * Accepts the phone wizard's values ("fall") and the overseer form's labels ("Fall (With Injury)").
 */
export function typeKeysForIncident(type) {
  const t = String(type || "").toLowerCase();
  if (!t) return [];
  if (/awol|elopement|unauthorized|wander/.test(t)) return ["unauthorized_absence"];
  if (/hospital/.test(t)) return ["hospitalization"];
  if (/death|died|passed/.test(t)) return ["other_explain"];
  if (/fall|injur|skin/.test(t)) return ["injury_accident"];
  return [];
}

// "Death" is not on the form; "Other (explain)" is ticked and the explanation goes in the description.
export function typeNeedsExplanation(type) {
  return /death|died|passed/.test(String(type || "").toLowerCase());
}

const pad = (n) => String(n).padStart(2, "0");

/** MM/DD/YYYY in Pacific time from an ISO timestamp or date; "" when unreadable. */
export function formatDatePT(v) {
  if (!v) return "";
  const s = String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t)?.value;
  return `${g("month")}/${g("day")}/${g("year")}`;
}

/** Whole years between a date of birth and a date (both ISO or MM/DD/YYYY-free); "" when either is missing. */
export function ageOn(dob, on) {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob || ""));
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(on || ""));
  if (!a || !b) return "";
  let age = Number(b[1]) - Number(a[1]);
  if (Number(b[2]) < Number(a[2]) || (Number(b[2]) === Number(a[2]) && Number(b[3]) < Number(a[3]))) age -= 1;
  return age >= 0 && age < 130 ? String(age) : "";
}

export function sexLetter(gender) {
  const g = String(gender || "").trim().toLowerCase();
  if (g === "male" || g === "m") return "M";
  if (g === "female" || g === "f") return "F";
  return "";
}

/** { area, number } from a free-form US phone; both "" when it does not have ten digits. */
export function splitPhone(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  if (d.length !== 10) return { area: "", number: String(phone || "").trim() };
  return { area: d.slice(0, 3), number: `${d.slice(3, 6)}-${d.slice(6)}` };
}

/** Street and "City, ST ZIP" from one address string; everything stays in `street` when it cannot be split. */
export function splitAddress(address) {
  const s = String(address || "").trim();
  const m = /^(.*?),\s*([^,]+?),?\s+([A-Z]{2})\s+(\d{5})(?:-\d{4})?$/.exec(s);
  if (m) return { street: m[1], cityStateZip: `${m[2]}, ${m[3]} ${m[4]}` };
  return { street: s, cityStateZip: "" };
}

/**
 * Everything the form is filled with, from CRM rows. residents: up to four rows of
 * { name, dateOccurred, age, sex, admitted } (the form has four).
 */
export function buildLic624Data({ incident, facility, residents, today } = {}) {
  const occurred = formatDatePT(incident?.reported_at);
  const ph = splitPhone(facility?.phone);
  const ad = splitAddress(facility?.address);
  const onISO = String(incident?.reported_at || "").slice(0, 10);
  const rows = (residents || []).slice(0, 4).map((r) => ({
    name: [r.first_name, r.last_name].filter(Boolean).join(" "),
    dateOccurred: occurred,
    age: ageOn(r.date_of_birth, onISO),
    sex: sexLetter(r.gender),
    admitted: formatDatePT(r.move_in_date),
  }));
  const typeKeys = typeKeysForIncident(incident?.incident_type);
  let description = String(incident?.description || "").trim();
  if (typeNeedsExplanation(incident?.incident_type)) description = `(Death of a resident.) ${description}`.trim();
  return {
    facilityName: String(facility?.licensee_name || facility?.display_name || facility?.name || "").replace(/^#\d+\s*/, "").trim(),
    fileNumber: String(facility?.care_home_license_number || "").trim(),
    phoneArea: ph.area,
    phoneNumber: ph.number,
    street: ad.street,
    cityStateZip: ad.cityStateZip,
    residents: rows,
    typeKeys,
    description,
    observed: "",
    immediateAction: "",
    medicalYes: null, // true / false / null = leave both boxes empty
    treatment: "",
    whereAdministered: "",
    administeredBy: "",
    followUp: "",
    actionPlanned: "",
    comments: "",
    physician: "",
    submittedBy: "",
    submittedDate: "",
    reviewedBy: "",
    reviewedDate: "",
    notified: { licensing: "", aps: "", ombudsman: "", guardian: "", lawEnforcement: "", placement: "" },
    generatedOn: today || "",
  };
}

/** Break text into lines no wider than maxWidth, using measure(str) -> width. Keeps explicit newlines. */
export function wrapText(text, measure, maxWidth) {
  const out = [];
  for (const para of String(text || "").replace(/\r/g, "").split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (measure(next) <= maxWidth) { line = next; continue; }
      if (line) out.push(line);
      if (measure(w) <= maxWidth) { line = w; continue; }
      let chunk = "";
      for (const ch of w) {
        if (measure(chunk + ch) > maxWidth) { out.push(chunk); chunk = ch; } else chunk += ch;
      }
      line = chunk;
    }
    out.push(line);
  }
  return out;
}

/**
 * Fit text into stacked line boxes. Tries one line per box at 9 pt, then two lines per box at 7 pt. Returns
 * { lines: [{text, boxIndex, slot, size}], overflow: "" } where overflow is the text that did not fit (goes on
 * the continuation page, and the last line says so).
 */
export function fitIntoBoxes(text, boxes, measureAt) {
  const clean = String(text || "").trim();
  if (!clean) return { lines: [], overflow: "" };
  const width = boxes[0][2] - 8;
  for (const [size, perBox] of [[9, 1], [7, 2]]) {
    const wrapped = wrapText(clean, (s) => measureAt(s, size), width);
    const cap = boxes.length * perBox;
    const placed = (ls) => ls.map((t, i) => ({ text: t, boxIndex: Math.floor(i / perBox), slot: i % perBox, size, perBox }));
    if (wrapped.length <= cap) return { lines: placed(wrapped), overflow: "" };
    if (perBox === 2) {
      const note = "(continued on the attached page)";
      const keep = wrapped.slice(0, cap - 1);
      return { lines: placed([...keep, note]), overflow: wrapped.slice(cap - 1).join("\n") };
    }
  }
  return { lines: [], overflow: "" };
}

// Line boxes per section (from the official form's fields).
export const DESCRIPTION_BOXES = [[19, 371, 574, 20], [18, 349, 574, 19], [18, 323, 574, 19], [18, 299, 574, 20], [18, 278, 574, 20]];
export const OBSERVED_BOXES = [[18, 250, 574, 17], [20, 228, 574, 18], [19, 205, 574, 16], [18, 180, 574, 18], [18, 156, 574, 18]];
export const IMMEDIATE_BOXES = [[19, 133, 574, 18], [18, 107, 574, 18], [18, 83, 574, 18], [18, 60, 574, 18], [18, 36, 574, 17]];
export const TREATMENT_BOXES = [[19, 733, 577, 16], [18, 714, 577, 17], [18, 694, 577, 17], [20, 679, 577, 17]];
export const FOLLOWUP_BOXES = [[18, 642, 576, 17], [17, 625, 576, 16], [18, 607, 576, 16], [18, 586, 576, 17], [18, 572, 576, 16]];
export const ACTION_BOXES = [[19, 552, 576, 15], [18, 532, 576, 16], [19, 512, 576, 17], [18, 496, 576, 16], [17, 479, 576, 15], [18, 461, 576, 17]];
export const COMMENT_BOXES = [
  [18, 442, 576, 16], [18, 423, 576, 16], [19, 407, 576, 16], [18, 388, 576, 16], [18, 371, 576, 15], [18, 353, 576, 15],
  [18, 334, 576, 17], [18, 316, 576, 16], [18, 298, 576, 15], [19, 280, 576, 16], [19, 262, 576, 17], [18, 244, 576, 16], [18, 228, 576, 15],
];
