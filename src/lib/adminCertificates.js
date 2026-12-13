/**
 * Administrator Certificates (CCLD RCFE) - pure rules for the Workforce > Administrator Certificates screens.
 *
 * No React and no data access here: the tables are read and written by src/lib/adminCertificatesData.js, and access is
 * decided by canViewAdminCertificates() in permissions.js (the client twin of public.is_admin_cert_access()).
 *
 * ONE function decides the expiration colours: expirationStatus(). The people list, the staff card and (Part 3) the
 * reminders all call it. Its numbers come from the admin_cert_settings row the caller passes in; nothing here holds a
 * threshold or a fee, so changing the numbers on the Settings tab changes every screen at once.
 *
 * Dates are 'YYYY-MM-DD' calendar dates and "today" is the Pacific calendar date (todayLA()), never a UTC slice
 * (CLAUDE.md section 3 rule 10). Session times are absolute instants shown and entered in Pacific time.
 */

import { laLocalToIso, isoToLaLocal } from "@/lib/timesheetLinkExtend";

// ── Stages (fixed list; mirrors the CHECK on admin_certificate.stage) ─────────

export const STAGES = [
  { value: "not_started", label: "Not started" },
  { value: "training", label: "In training" },
  { value: "exam_scheduled", label: "Exam scheduled" },
  { value: "exam_passed_mailing_docs", label: "Exam passed - mailing documents" },
  { value: "submitted_to_acb", label: "Submitted to ACB" },
  { value: "active", label: "Active" },
  { value: "renewal_window", label: "Renewal window" },
  { value: "renewal_submitted", label: "Renewal submitted" },
  { value: "expired", label: "Expired" },
  { value: "blocked", label: "Blocked" },
];
export const STAGE_VALUES = STAGES.map((s) => s.value);
/** Filter value for a person who has no certificate record yet (an applicant, name only). */
export const NO_CERTIFICATE = "none";

export function stageLabel(stage) {
  return STAGES.find((s) => s.value === stage)?.label || (stage ? String(stage) : "—");
}

// ── Sessions ──────────────────────────────────────────────────────────────────

export const SESSION_KINDS = [
  { value: "training_class", label: "Training class" },
  { value: "exam_attempt_1", label: "Exam attempt 1" },
  { value: "exam_attempt_2", label: "Exam attempt 2" },
  { value: "exam_attempt_3", label: "Exam attempt 3" },
];
export const SESSION_STATUSES = [
  { value: "booked", label: "Booked" },
  { value: "done", label: "Done" },
  { value: "moved", label: "Moved" },
  { value: "cancelled", label: "Cancelled" },
];
export const UPCOMING_DAYS = 14;
export const sessionKindLabel = (k) => SESSION_KINDS.find((x) => x.value === k)?.label || String(k || "—");
export const sessionStatusLabel = (s) => SESSION_STATUSES.find((x) => x.value === s)?.label || String(s || "—");

const LA_TZ = "America/Los_Angeles";

/** Pacific wall time for display, e.g. "Tue, Dec 15, 2026, 9:00 AM PT". */
export function formatSessionTime(instant) {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return "—";
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: LA_TZ, weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(d);
  return `${text} PT`;
}

/** Instant -> value for <input type="datetime-local"> in Pacific wall time. */
export const sessionToInput = (instant) => isoToLaLocal(instant);
/** <input type="datetime-local"> value read as Pacific wall time -> ISO instant (null if blank/invalid). */
export const inputToSession = (value) => laLocalToIso(value);

/** Booked sessions starting from `nowMs` up to `days` days ahead, soonest first. */
export function upcomingSessions(sessions, nowMs, days = UPCOMING_DAYS) {
  const end = nowMs + days * 86_400_000;
  return (sessions || [])
    .filter((s) => {
      if (s.status !== "booked") return false;
      const t = new Date(s.start_at).getTime();
      return Number.isFinite(t) && t >= nowMs && t <= end;
    })
    .sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
}

// ── Expiration colours (the ONE shared function) ──────────────────────────────

export const EXPIRATION_LEVELS = {
  NO_DATE: "no_date",
  NO_SETTINGS: "no_settings",
  OK: "ok",
  HEADS_UP: "heads_up",
  WINDOW_OPEN: "window_open",
  DUE_NOW: "due_now",
  EXPIRED: "expired",
};

// Tailwind classes per level. Gray / amber / orange / red are the decided colours.
export const EXPIRATION_TONES = {
  [EXPIRATION_LEVELS.HEADS_UP]: "bg-gray-100 text-gray-700 border-gray-300",
  [EXPIRATION_LEVELS.WINDOW_OPEN]: "bg-amber-100 text-amber-800 border-amber-300",
  [EXPIRATION_LEVELS.DUE_NOW]: "bg-orange-100 text-orange-800 border-orange-400",
  [EXPIRATION_LEVELS.EXPIRED]: "bg-red-100 text-red-700 border-red-400",
};
const EXPIRATION_LABELS = {
  [EXPIRATION_LEVELS.HEADS_UP]: "Start 40 hours",
  [EXPIRATION_LEVELS.WINDOW_OPEN]: "Window open",
  [EXPIRATION_LEVELS.DUE_NOW]: "Due now",
  [EXPIRATION_LEVELS.EXPIRED]: "Expired",
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function dayNumber(date) {
  const m = DATE_RE.exec(String(date || ""));
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** Whole calendar days from `fromDate` to `toDate` ('YYYY-MM-DD'); negative when `toDate` is earlier; null if either is invalid. */
export function daysBetween(fromDate, toDate) {
  const a = dayNumber(fromDate);
  const b = dayNumber(toDate);
  return a === null || b === null ? null : b - a;
}

const positive = (n) => Number.isFinite(Number(n)) && Number(n) > 0;

/** True when settings carries the four day thresholds (positive numbers). The fee is checked where it is shown. */
export function settingsReady(settings) {
  return !!settings && ["heads_up_days", "window_days", "due_days"].every((k) => positive(settings[k]));
}

/** "$300.00" from a numeric or numeric-string fee; null when it is not a number. */
export function formatFee(amount) {
  const n = Number(amount);
  if (amount === null || amount === undefined || amount === "" || !Number.isFinite(n)) return null;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Where a certificate stands, by its expiration date.
 *
 * @param {string|null} expirationDate  'YYYY-MM-DD'
 * @param {string} today                'YYYY-MM-DD' Pacific (todayLA())
 * @param {object} settings             the admin_cert_settings row: heads_up_days, window_days, due_days, late_fee_amount
 * @returns {{level:string, daysLeft:number|null, label:string, tone:string, lateFee:string|null}}
 *
 * daysLeft = expiration date minus today (negative once it has passed). Boundaries are INCLUSIVE and checked
 * nearest-first, so a date exactly `due_days` away is "due now", exactly `window_days` away is "window open", exactly
 * `heads_up_days` away is "start 40 hours", and expiring today (daysLeft 0) is still "due now". Only a date strictly
 * before today is "expired" (red), and only that level carries the late-fee badge text (lateFee).
 */
export function expirationStatus(expirationDate, today, settings) {
  const daysLeft = daysBetween(today, expirationDate);
  if (daysLeft === null) {
    return { level: EXPIRATION_LEVELS.NO_DATE, daysLeft: null, label: "No date", tone: "", lateFee: null };
  }
  if (!settingsReady(settings)) {
    // The numbers have not loaded (or are unusable): say so rather than guess a colour.
    return { level: EXPIRATION_LEVELS.NO_SETTINGS, daysLeft, label: "", tone: "", lateFee: null };
  }
  let level = EXPIRATION_LEVELS.OK;
  if (daysLeft < 0) level = EXPIRATION_LEVELS.EXPIRED;
  else if (daysLeft <= Number(settings.due_days)) level = EXPIRATION_LEVELS.DUE_NOW;
  else if (daysLeft <= Number(settings.window_days)) level = EXPIRATION_LEVELS.WINDOW_OPEN;
  else if (daysLeft <= Number(settings.heads_up_days)) level = EXPIRATION_LEVELS.HEADS_UP;
  return {
    level,
    daysLeft,
    label: EXPIRATION_LABELS[level] || "",
    tone: EXPIRATION_TONES[level] || "",
    lateFee: level === EXPIRATION_LEVELS.EXPIRED ? formatFee(settings.late_fee_amount) : null,
  };
}

/** "12 days left" / "Today" / "5 days past". Plain words for a days-left number. */
export function daysLeftText(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "—";
  if (daysLeft === 0) return "Today";
  if (daysLeft === 1) return "1 day left";
  if (daysLeft === -1) return "1 day past";
  return daysLeft > 0 ? `${daysLeft} days left` : `${Math.abs(daysLeft)} days past`;
}

// ── People list rows ──────────────────────────────────────────────────────────

/**
 * One row per person. A person with several certificates shows the most urgent one (earliest expiration, expired first);
 * the rest are counted in extraCertificates and open from the person's detail.
 */
export function pickPrimaryCertificate(certs, today) {
  if (!certs || certs.length === 0) return null;
  const withDays = certs.map((c) => ({ c, d: daysBetween(today, c.expiration_date) }));
  const dated = withDays.filter((x) => x.d !== null).sort((a, b) => a.d - b.d);
  if (dated.length) return dated[0].c;
  return [...certs].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))[0];
}

export function buildPeopleRows({ persons, certificates, homes, facilities, today, settings }) {
  const facilityName = new Map((facilities || []).map((f) => [f.id, f.name]));
  const certsByPerson = new Map();
  for (const c of certificates || []) {
    if (!certsByPerson.has(c.person_id)) certsByPerson.set(c.person_id, []);
    certsByPerson.get(c.person_id).push(c);
  }
  const homesByCert = new Map();
  for (const h of homes || []) {
    if (!homesByCert.has(h.certificate_id)) homesByCert.set(h.certificate_id, []);
    homesByCert.get(h.certificate_id).push(h);
  }
  return (persons || []).map((person) => {
    const certs = certsByPerson.get(person.id) || [];
    const certificate = pickPrimaryCertificate(certs, today);
    const status = expirationStatus(certificate?.expiration_date ?? null, today, settings);
    const homeRows = certificate ? homesByCert.get(certificate.id) || [] : [];
    return {
      person,
      certificate,
      extraCertificates: Math.max(0, certs.length - 1),
      status,
      daysLeft: status.daysLeft,
      homeNames: homeRows.map((h) => facilityName.get(h.facility_id) || "Unknown home").sort((a, b) => a.localeCompare(b)),
      hasLogin: !!person.user_profile_id,
      stage: certificate ? certificate.stage : NO_CERTIFICATE,
    };
  });
}

/** Most urgent first: earliest expiration (already-expired first, most overdue at the top), then undated rows, then by legal name. */
export function sortRowsByUrgency(rows) {
  return [...rows].sort((a, b) => {
    const ad = a.daysLeft;
    const bd = b.daysLeft;
    if (ad !== null && bd !== null && ad !== bd) return ad - bd;
    if (ad === null && bd !== null) return 1;
    if (ad !== null && bd === null) return -1;
    return String(a.person.legal_name || "").localeCompare(String(b.person.legal_name || ""));
  });
}

/** stage: 'all' | NO_CERTIFICATE | a stage value. Inactive people are hidden unless includeInactive. */
export function filterRows(rows, { stage = "all", includeInactive = false } = {}) {
  return rows.filter((r) => {
    if (!includeInactive && r.person.active === false) return false;
    if (stage === "all") return true;
    return r.stage === stage;
  });
}

// ── Check memo line (legal documents use the LEGAL name) ──────────────────────

/** 'YYYY-MM-DD' -> 'MM/DD/YYYY' (no timezone maths); '' when invalid. */
export function formatDob(dob) {
  const m = DATE_RE.exec(String(dob || ""));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

/** "<certificate number> / DOB <date of birth>". text is null (with `missing` naming why) until both are on file. */
export function checkMemoLine(certNumber, dob) {
  const number = String(certNumber ?? "").trim();
  const born = formatDob(dob);
  const missing = [];
  if (!number) missing.push("certificate number");
  if (!born) missing.push("date of birth");
  return { text: missing.length ? null : `${number} / DOB ${born}`, missing };
}

// ── Packet checklist ──────────────────────────────────────────────────────────
// The item keys are exactly the ones decided. fee_check is in BOTH lists, and admin_cert_packet_item is unique on
// (certificate_id, item_key), so the stored key carries the list name: new:fee_check and renewal:fee_check are two rows.

export const PACKET_LISTS = {
  new: {
    title: "New certificate",
    items: [
      { key: "congratulatory_letter_copy", label: "Copy of congratulatory letter" },
      { key: "extension_letter_copy", label: "Copy of extension letter" },
      { key: "lic_9214_filled", label: "LIC 9214 filled out" },
      { key: "ictp_certificate", label: "ICTP certificate" },
      { key: "lic_508", label: "LIC 508" },
      { key: "lic_9163_copy", label: "Copy of LIC 9163" },
      { key: "fee_check", label: "Fee check" },
    ],
  },
  renewal: {
    title: "Renewal",
    items: [
      { key: "lic_9214_renewal", label: "LIC 9214 (renewal)" },
      { key: "forty_hours_proof", label: "Proof of 40 hours" },
      { key: "cultural_competency_if_needed", label: "Cultural competency (if needed)" },
      { key: "fee_check", label: "Fee check" },
      { key: "double_hours_if_expired", label: "Double hours (if expired)" },
    ],
  },
};
export const packetStorageKey = (list, key) => `${list}:${key}`;

// The lists the screen shows come from public.admin_cert_packet_template (migration 20261213164000), which was seeded from
// PACKET_LISTS above. PACKET_LISTS stays here as the seed's source and as the fallback when the template cannot be read.
// The template's kind new_certificate is the stored-key prefix "new"; renewal is "renewal".
export const TEMPLATE_KIND_BY_LIST = { new: "new_certificate", renewal: "renewal" };

/**
 * { new: { title, items: [{ key, label, id, hidden, sortOrder }] }, renewal: {...} } from the template rows.
 * Hidden items are left out unless includeHidden (the executive editor). Order = sort_order, then label.
 */
export function listsFromTemplate(templateRows, { includeHidden = false } = {}) {
  const out = {};
  for (const [list, kind] of Object.entries(TEMPLATE_KIND_BY_LIST)) {
    const items = (templateRows || [])
      .filter((r) => r.kind === kind && (includeHidden || !r.hidden))
      .sort((x, y) => (x.sort_order - y.sort_order) || String(x.label).localeCompare(String(y.label)))
      .map((r) => ({ key: r.item_key, label: r.label, id: r.id, hidden: !!r.hidden, sortOrder: r.sort_order }));
    out[list] = { title: PACKET_LISTS[list].title, items };
  }
  return out;
}

/** { itemKey: boolean } for one list, from the stored rows of a certificate. */
export function packetState(rows, list, lists = PACKET_LISTS) {
  const done = new Map((rows || []).map((r) => [r.item_key, !!r.done]));
  return Object.fromEntries(lists[list].items.map((i) => [i.key, done.get(packetStorageKey(list, i.key)) === true]));
}

/** The rows to write for a list: only items whose ticked state differs from what is stored. */
export function packetChanges(rows, list, wanted, nowIso, lists = PACKET_LISTS) {
  const before = packetState(rows, list, lists);
  return lists[list].items
    .filter((i) => !!wanted[i.key] !== before[i.key])
    .map((i) => ({ item_key: packetStorageKey(list, i.key), done: !!wanted[i.key], done_at: wanted[i.key] ? nowIso : null }));
}

/** A sentence saying why this checklist label cannot be used, or null. */
export function validateItemLabel(label) {
  const t = String(label ?? "").trim();
  if (!t) return "Type a name for the item.";
  if (t.length > 120) return `The name is ${t.length} characters. The limit is 120.`;
  return null;
}

/**
 * The sort_order writes needed after moving the item at `index` one place (dir -1 up, +1 down); null at an edge.
 * The whole list is renumbered 10, 20, 30 ... and only items whose number changes are returned, so equal or gappy
 * numbers cannot leave a move without effect.
 */
export function moveItemUpdates(items, index, dir) {
  const j = index + dir;
  if (index < 0 || j < 0 || j >= items.length) return null;
  const next = [...items];
  [next[index], next[j]] = [next[j], next[index]];
  return next
    .map((it, n) => ({ id: it.id, sort_order: (n + 1) * 10, was: it.sortOrder }))
    .filter((u) => u.sort_order !== u.was)
    .map(({ id, sort_order }) => ({ id, sort_order }));
}

// ── Names ─────────────────────────────────────────────────────────────────────

/** The text box holds "also known as" names separated by commas or new lines. */
export function parseAkaInput(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text || "").split(/[,\n]/)) {
    const v = part.trim();
    const k = v.toLowerCase();
    if (v && !seen.has(k)) { seen.add(k); out.push(v); }
  }
  return out;
}
export const akaToInput = (arr) => (Array.isArray(arr) ? arr.join(", ") : "");

/** "Legal Name" or "Legal Name (Everyday Name)" for the administrator on record; legal name leads because this is an official designation. */
export function onRecordLabel(entry) {
  if (!entry || !String(entry.legal_name || "").trim()) return "";
  const legal = String(entry.legal_name).trim();
  const everyday = String(entry.display_name || "").trim();
  return everyday && everyday.toLowerCase() !== legal.toLowerCase() ? `${legal} (${everyday})` : legal;
}

/** Everyday name when there is one, else the legal name. Legal documents use legal_name directly, never this. */
export const everydayName = (person) => (person?.display_name || "").trim() || person?.legal_name || "";

// ── Linking a login (user confirms; nothing links on its own) ─────────────────

const norm = (s) => String(s || "").trim().toLowerCase();

/** The login whose email equals the staff row's contact email, unless that login is already linked to someone. */
export function loginMatchForStaff(staffEmail, profiles, linkedProfileIds = []) {
  const want = norm(staffEmail);
  if (!want) return null;
  const taken = new Set(linkedProfileIds);
  return (profiles || []).find((p) => norm(p.email) === want && !taken.has(p.id)) || null;
}

// ── Validation (the database re-checks what it can) ───────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validatePerson(f) {
  const errors = {};
  if (!String(f.legal_name || "").trim()) errors.legal_name = "Legal name is required.";
  if (f.contact_email && !EMAIL_RE.test(String(f.contact_email).trim())) errors.contact_email = "Enter a valid email address.";
  if (f.dob && dayNumber(f.dob) === null) errors.dob = "Enter a valid date.";
  return errors;
}

export function validateCertificate(f) {
  const errors = {};
  if (!STAGE_VALUES.includes(f.stage)) errors.stage = "Choose a stage.";
  for (const k of ["issued_date", "expiration_date", "application_submitted_date"]) {
    if (f[k] && dayNumber(f[k]) === null) errors[k] = "Enter a valid date.";
  }
  if (!errors.issued_date && !errors.expiration_date && f.issued_date && f.expiration_date && f.expiration_date <= f.issued_date) {
    errors.expiration_date = "The expiration date must be after the issued date.";
  }
  return errors;
}

export function validateSession(f) {
  const errors = {};
  if (!f.certificate_id) errors.certificate_id = "Choose a certificate.";
  if (!SESSION_KINDS.some((k) => k.value === f.kind)) errors.kind = "Choose what kind of session this is.";
  if (!inputToSession(f.start_local)) errors.start_local = "Enter the date and time (Pacific).";
  return errors;
}

/** Settings must be whole positive days in a sensible order: heads-up >= window >= due >= escalate; fee >= 0. */
export function validateSettings(f) {
  const errors = {};
  const keys = ["heads_up_days", "window_days", "due_days", "escalate_days"];
  for (const k of keys) {
    const n = Number(f[k]);
    if (!Number.isInteger(n) || n <= 0) errors[k] = "Enter a whole number of days, 1 or more.";
  }
  if (!Object.keys(errors).length) {
    if (!(Number(f.heads_up_days) >= Number(f.window_days))) errors.window_days = "The window must not be longer than the heads-up.";
    else if (!(Number(f.window_days) >= Number(f.due_days))) errors.due_days = "Due-now must not be longer than the window.";
    else if (!(Number(f.due_days) >= Number(f.escalate_days))) errors.escalate_days = "Escalate must not be longer than due-now.";
  }
  const fee = Number(f.late_fee_amount);
  if (f.late_fee_amount === "" || f.late_fee_amount === null || !Number.isFinite(fee) || fee < 0) errors.late_fee_amount = "Enter an amount, 0 or more.";
  return errors;
}

/** '' -> null for text/date fields before they are written. */
export const blankToNull = (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") { const t = v.trim(); return t === "" ? null : t; }
  return v;
};
