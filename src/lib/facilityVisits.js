// Licensing & Ombudsman visits tab (care-home page). Pure rules: lists, labels, due-date helpers, role gate.
// The database is the authority (facility_visit_save / can_use_facility_visits); this file only decides what is shown.
import { canViewFacilityLicensing } from "@/lib/permissions";

export const VISIT_AGENCIES = [
  { value: "licensing", label: "Licensing (CCLD)" },
  { value: "ombudsman", label: "Ombudsman" },
];

export function agencyLabel(value) {
  return value === "ombudsman" ? "Ombudsman" : "Licensing";
}

export const CITATION_STATUSES = [
  { value: "open", label: "Open" },
  { value: "poc_submitted", label: "Plan submitted" },
  { value: "cleared", label: "Cleared" },
  { value: "appealed", label: "Appealed" },
  { value: "overturned", label: "Overturned" },
];
export const CLOSED_CITATION_STATUSES = ["cleared", "overturned"];

export const OTHER_REASON = "__other__";

/**
 * Starter list of reasons a residential care home for the elderly (RCFE) can be cited under California Title 22,
 * Division 6, Chapter 8. Grouped by topic. UNCHECKED AGAINST THE OFFICIAL TEXT: the section number is shown only where it
 * is well known; the rest are plain-language reasons with no number. "Other" lets staff write in anything else.
 * To change the list, edit it here (the database stores whatever title and section were chosen).
 */
export const CITATION_REASON_GROUPS = [
  { group: "Licensing and reporting", items: [
    { title: "Reporting requirements (unusual incident not reported)", section: "87211" },
    { title: "Capacity / ambulatory and non-ambulatory limits", section: "87204" },
    { title: "License or notices not posted", section: "" },
    { title: "Unreported or late incident report", section: "" },
  ] },
  { group: "Staffing and training", items: [
    { title: "Personnel requirements (staffing, supervision, qualifications)", section: "87411" },
    { title: "Personnel records incomplete", section: "87412" },
    { title: "Administrator qualifications or certification", section: "" },
    { title: "Staff training / CPR and First Aid not current", section: "" },
    { title: "Criminal record clearance missing", section: "" },
    { title: "Not enough staff on duty", section: "" },
  ] },
  { group: "Residents' rights and care", items: [
    { title: "Personal rights of residents", section: "87468" },
    { title: "Resident records incomplete", section: "87506" },
    { title: "Admission agreement, appraisal or care plan missing or out of date", section: "" },
    { title: "Incidental medical care", section: "87465" },
    { title: "Abuse, neglect or unsafe supervision", section: "" },
    { title: "Restraints or unapproved restrictions", section: "" },
  ] },
  { group: "Medications", items: [
    { title: "Centrally stored medications", section: "87555" },
    { title: "Medication administration or records", section: "" },
  ] },
  { group: "Building and safety", items: [
    { title: "Fire clearance", section: "87202" },
    { title: "Fire safety (alarms, extinguishers, exits, drills)", section: "87203" },
    { title: "Maintenance and operation of the home", section: "87303" },
    { title: "Hot water or room temperature", section: "" },
    { title: "Sanitation, pests or cleanliness", section: "" },
    { title: "Bedrooms, furnishings or bathrooms", section: "" },
    { title: "Emergency and disaster plan", section: "" },
  ] },
  { group: "Food", items: [
    { title: "Food service, menus or special diets", section: "" },
  ] },
];

export const CITATION_REASONS = CITATION_REASON_GROUPS.flatMap(g => g.items);

/** Dropdown value for a saved citation: its listed reason, or the "other" write-in. */
export function reasonChoiceFor(title) {
  const t = String(title || "").trim();
  if (!t) return "";
  return CITATION_REASONS.some(r => r.title === t) ? t : OTHER_REASON;
}

/** Title and section to save from the dropdown choice (+ write-in). Returns null while nothing usable is chosen. */
export function resolveReason(choice, otherText, sectionOverride) {
  if (!choice) return null;
  if (choice === OTHER_REASON) {
    const title = String(otherText || "").trim();
    return title ? { title, section: String(sectionOverride || "").trim() } : null;
  }
  const hit = CITATION_REASONS.find(r => r.title === choice);
  if (!hit) return null;
  return { title: hit.title, section: String(sectionOverride || "").trim() || hit.section };
}

/** The day before a correction due date (calendar math on the date string, no timezone involved). */
export function dayBefore(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** open | overdue | due_soon (within 7 days) | closed, for one citation. `todayISO` must be todayLA(). */
export function citationState(citation, todayISO) {
  if (CLOSED_CITATION_STATUSES.includes(citation?.status)) return "closed";
  const due = citation?.poc_due_date;
  if (!due) return "open";
  if (due < todayISO) return "overdue";
  const soon = new Date(`${todayISO}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 7);
  return due <= soon.toISOString().slice(0, 10) ? "due_soon" : "open";
}

/** Counts for the tab header. */
export function visitSummary(visits, todayISO) {
  let open = 0, overdue = 0, dueSoon = 0;
  for (const v of visits || []) {
    for (const c of v.deficiencies || []) {
      const s = citationState(c, todayISO);
      if (s === "closed") continue;
      open += 1;
      if (s === "overdue") overdue += 1;
      if (s === "due_soon") dueSoon += 1;
    }
  }
  return { open, overdue, dueSoon };
}

/** Client twin of public.can_use_facility_visits(): the licensing seats, or an Administrator Overseer (home-scoped by the database). */
export function canUseFacilityVisits(functionalRole) {
  return canViewFacilityLicensing(functionalRole) || functionalRole === "home_overseer";
}

/** Changing or removing an attached document stays with the licensing seats. Adding one is open to everyone who can use
 * the tab, the overseer included for her homes (facility_visit_attach_document, 2026-12-29). */
export function canAttachVisitDocuments(functionalRole) {
  return canViewFacilityLicensing(functionalRole);
}

/** Removing a citation is for the licensing seats. */
export function canRemoveCitation(functionalRole) {
  return canViewFacilityLicensing(functionalRole);
}

/** Blank form values for a new citation. */
export function emptyCitation() {
  return {
    id: null, choice: "", other: "", violation: "", section_cited: "", deficiency_text: "", poc_text: "",
    poc_due_date: "", responsible: "", responsible_name: "", status: "open", deficiency_type: "",
  };
}

/** Citation types (the existing deficiency_type column). Type A tasks are due ON the correction date (Type A is
 * usually due the next business day); Type B and technical violation tasks the day before (owner rules 2026-12-29). */
export const CITATION_TYPES = [
  { value: "type_a", label: "Type A" },
  { value: "type_b", label: "Type B" },
  { value: "technical", label: "Technical violation" },
];
const CITATION_TYPE_VALUES = CITATION_TYPES.map(t => t.value);
export const isCitationType = (v) => CITATION_TYPE_VALUES.includes(v);

/** Label for a saved deficiency_type ("other" and blank were allowed before these three). */
export function citationTypeLabel(v) {
  return CITATION_TYPES.find(t => t.value === v)?.label || "";
}

/** Default repeat window. The database reads the overseer_rule row 'citation_repeat_window_months' (citation_repeat_window_months());
 * the screen asks for the same number and falls back to this only when it cannot. */
export const REPEAT_WINDOW_MONTHS = 6;

/** Common exact violations, offered as suggestions on the visit form (the box takes any text). One code section can hold
 * several of these (87411 holds the first four), which is why repeats match the violation and not the code. */
export const VIOLATION_SUGGESTIONS = [
  "Staff working with no fingerprint clearance",
  "Fingerprinted but not associated to this home",
  "Fingerprinted but not cleared",
  "TB test missing or out of date",
  "Health screening missing",
  "Personnel record missing",
  "CPR / First Aid not current",
  "Unusual incident not reported",
  "Missed doctor's appointment",
  "Medication not given as ordered",
  "Centrally stored medication not locked",
  "Resident appraisal or care plan out of date",
  "Fire extinguisher missing or out of date",
  "Smoke detector not working",
  "Hot water too hot or too cold",
];

/** The violation as it is compared: trimmed, inner spaces collapsed. Case is ignored when comparing. */
export function normalizeViolation(v) {
  return String(v || "").trim().replace(/\s+/g, " ");
}

/** A whole number of months 1-36, else the default. */
export function repeatWindowMonths(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 36 ? n : REPEAT_WINDOW_MONTHS;
}

/** Repeat violations (owner rule 2026-12-29, Home Director's rule): the same EXACT violation at the same home on an earlier
 * visit inside the repeat window brings an immediate civil penalty. The code section and the "cited for" reason do not decide
 * it. Mirrors the check in facility_visit_save(). `earlier` = [{ visit_id, visit_date, violation }].
 * Returns the newest earlier match, or null. A citation with no violation is never a repeat. */
export function findRepeatCitation(violation, visitDate, visitId, earlier, windowMonths = REPEAT_WINDOW_MONTHS) {
  const key = normalizeViolation(violation).toLowerCase();
  if (!key || !visitDate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(visitDate));
  if (!m) return null;
  const months = repeatWindowMonths(windowMonths);
  // N months back, the day clamped to the month's end (Aug 31 -> Feb 28), as Postgres' "- make_interval(months => N)" does.
  const back = new Date(Date.UTC(+m[1], +m[2] - 1 - months, 1));
  const last = new Date(Date.UTC(back.getUTCFullYear(), back.getUTCMonth() + 1, 0)).getUTCDate();
  back.setUTCDate(Math.min(+m[3], last));
  const fromIso = back.toISOString().slice(0, 10);
  const hits = (earlier || []).filter(c => c.visit_id !== visitId && c.visit_date
    && normalizeViolation(c.violation).toLowerCase() === key
    && c.visit_date <= visitDate && c.visit_date >= fromIso);
  hits.sort((a, b) => (a.visit_date < b.visit_date ? 1 : -1));
  return hits[0] || null;
}

/** The civil penalty part of the visit form. Returns { value } for facility_visit_save, or { error }. */
export function penaltyPayload(p, agency) {
  if (!p || p.imposed === "") return { value: undefined };
  if (p.imposed === "no") return { value: { imposed: false } };
  if (agency !== "licensing") return { error: "Only a licensing visit can carry a civil penalty." };
  // Commas only as thousands separators ("1,250.00"); "12,50" is refused rather than read as 1250.
  const raw = String(p.amount || "").replace(/[$\s]/g, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(raw)) return { error: "Enter the civil penalty amount, for example 500 or 1,250.00." };
  const amt = raw.replace(/,/g, "");
  if (Number(amt) <= 0 || Number(amt) >= 1000000) return { error: "Enter the civil penalty amount (more than $0 and under $1,000,000)." };
  if (!p.due_date) return { error: "Enter the civil penalty due date." };
  return { value: { imposed: true, amount: amt, due_date: p.due_date, notes: p.notes || "" } };
}

export const PENALTY_STATUS_LABEL = {
  awaiting_invoice: "Waiting for the invoice in the mail",
  ready_to_pay: "Invoice delivered, waiting for accounting to pay",
  paid: "Paid",
  cancelled: "Taken off",
};

/** The day a citation's correction task is due, or "" when there is no correction date. */
export function citationTaskDue(deficiencyType, pocDueDate) {
  if (!pocDueDate) return "";
  return deficiencyType === "type_a" ? pocDueDate : dayBefore(pocDueDate);
}

/** Select value for a Responsible pick: "u:<login id>" or "s:<staff id>" (an administrator with no CRM login). */
export function responsibleKey(p) {
  if (p?.user_id) return `u:${p.user_id}`;
  if (p?.staff_id) return `s:${p.staff_id}`;
  return "";
}

/** Form state from a saved citation row. */
export function citationToForm(c) {
  const choice = reasonChoiceFor(c.regulation_title);
  return {
    id: c.id, choice, other: choice === OTHER_REASON ? c.regulation_title || "" : "", violation: c.violation || "",
    section_cited: c.section_cited || "", deficiency_text: c.deficiency_text || "", poc_text: c.poc_text || "",
    poc_due_date: c.poc_due_date || "",
    responsible: c.responsible_user_id ? `u:${c.responsible_user_id}`
      : c.responsible_staff_id ? `s:${c.responsible_staff_id}`
      : (c.responsible_name ? "__typed__" : ""),
    responsible_name: c.responsible_name || "", status: c.status || "open",
    deficiency_type: isCitationType(c.deficiency_type) ? c.deficiency_type : "",
  };
}

/** The citation payload facility_visit_save takes. Returns { error } when a citation is not ready. */
export function citationPayload(f) {
  const reason = resolveReason(f.choice, f.other, f.section_cited);
  if (!reason) return { error: "Choose what the home was cited for (or write it in under Other)." };
  if (!isCitationType(f.deficiency_type)) return { error: "Choose Type A, Type B or Technical violation for each citation." };
  const violation = normalizeViolation(f.violation);
  if (!violation) return { error: "Write the exact violation for each citation (for example: TB test missing). It is how repeats are found." };
  if (violation.length > 300) return { error: "Keep the exact violation under 300 characters." };
  const typed = f.responsible === "__typed__";
  const r = String(f.responsible || "");
  return {
    value: {
      ...(f.id ? { id: f.id } : {}),
      regulation_title: reason.title,
      section_cited: reason.section,
      violation,
      deficiency_text: f.deficiency_text,
      poc_text: f.poc_text,
      poc_due_date: f.poc_due_date || "",
      deficiency_type: f.deficiency_type,
      responsible_user_id: r.startsWith("u:") ? r.slice(2) : "",
      responsible_staff_id: r.startsWith("s:") ? r.slice(2) : "",
      // A name typed before 2026-12-29 is sent back unchanged so it is kept; no new typed names.
      responsible_name: typed ? f.responsible_name : "",
      status: f.status || "open",
    },
  };
}

/** The reason in the list whose section number matches a section printed on a report ("87303(a)" matches "87303"), or null. */
export function reasonForSection(section) {
  const base = String(section || "").match(/\d{4,5}(?:\.\d+)?/)?.[0];
  if (!base) return null;
  return CITATION_REASONS.find(r => r.section && r.section === base) || null;
}

/**
 * Fill the visit form from an AI read of a scanned report (edge function read-visit-report). Only empty boxes are filled,
 * so nothing a person already typed is overwritten; each citation on the report is added as a new citation box (an empty
 * box opened by choosing "Cited" is replaced). Returns { form, cites, added }. The person still checks it and presses Save.
 */
const VISIT_KIND_LABEL = {
  complaint: "Complaint investigation", annual: "Annual / required inspection", case_management: "Case management visit",
  follow_up: "Follow-up visit", other: "Visit",
};
const FINDING_LABEL = {
  substantiated: "Substantiated", unsubstantiated: "Unsubstantiated", inconclusive: "Inconclusive",
  needs_further_investigation: "Needs further investigation",
};

/**
 * The short summary a scanned report puts in Notes (only when Notes is blank): what kind of visit, the complaint number,
 * the times, who they met with, each allegation and its finding, the overall result and the evaluator's phone.
 * Empty string when the read has none of these (an older read, or a plain inspection with only citations).
 */
export function reportNotesSummary(read) {
  if (!read) return "";
  const lines = [];
  const head = [];
  if (read.visitKind) head.push(VISIT_KIND_LABEL[read.visitKind] || "Visit");
  if (read.complaintNumber) head.push(`complaint #${read.complaintNumber}`);
  if (head.length) lines.push(head.join(", "));
  if (read.timeBegan || read.timeCompleted) lines.push(`Time: ${read.timeBegan || "?"} to ${read.timeCompleted || "?"}`);
  if (read.metWith) lines.push(`Met with: ${read.metWith}`);
  (read.allegations || []).forEach((a, i) => {
    lines.push(`Allegation ${i + 1}: ${a.text}${a.finding ? ` (${FINDING_LABEL[a.finding] || a.finding})` : ""}`);
  });
  if (read.overallFinding) lines.push(`Result: ${read.overallFinding}`);
  if (read.inspectorPhone) lines.push(`Evaluator phone: ${read.inspectorPhone}`);
  return lines.join("\n");
}

export function applyReportRead(form, cites, read) {
  if (!read || read.isReport === false) return { form, cites, added: 0 };
  const next = { ...form };
  if (!next.visit_date && read.visitDate) next.visit_date = read.visitDate;
  if (read.agency && !form.visit_date) next.visit_agency = read.agency; // "Who visited" always has a value; a new form takes the report's
  if (!next.lpa_name && read.inspector) next.lpa_name = read.inspector;
  const summary = reportNotesSummary(read);
  if (summary && !String(next.notes || "").trim()) next.notes = summary;
  const found = (read.citations || []).map(c => {
    const hit = reasonForSection(c.section);
    return {
      ...emptyCitation(),
      choice: hit ? hit.title : OTHER_REASON,
      other: hit ? "" : (c.title || (c.section ? `Section ${c.section}` : "Citation from the report")),
      section_cited: c.section || "",
      deficiency_text: c.whatItSaid || "",
      poc_text: c.plan || "",
      poc_due_date: c.dueDate || "",
      deficiency_type: isCitationType(c.type) ? c.type : "",
    };
  });
  if (!next.cited) {
    if (found.length || read.cited === true) next.cited = "yes";
    else if (read.cited === false) next.cited = "no";
  }
  const isBlank = (c) => !c.id && !c.choice && !c.deficiency_text && !c.poc_text && !c.poc_due_date && !c.responsible;
  const kept = (cites || []).filter(c => !isBlank(c));
  let outCites = [...kept, ...found];
  if (next.cited === "yes" && outCites.length === 0) outCites = [emptyCitation()];
  return { form: next, cites: outCites, added: found.length };
}
