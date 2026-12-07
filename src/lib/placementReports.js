import { canViewPlacementReports } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";
import { overseerAccountabilityGate, OVERSEER_ACCOUNTABILITY_REPORT_ID } from "@/lib/overseerAccountability";

// ─────────────────────────────────────────────────────────────────────────────
// Placement Reports (/agent-metrics) — the report list and the Former
// Residents row model.
//
// The picker copies the Financial Reports pattern
// (src/components/finance/ReportTypeSelector.jsx): a REPORT_TYPES list, one
// access predicate per report, and the choice kept in ?report=.
//
// Former Residents rows come only from public.placement_report_former_residents(),
// which applies every rule (discharged only, never do-not-readmit, deceased
// behind the box, active duplicates hidden, 60-day default) and refuses a seat
// that fails public.can_view_placement_reports(). The screen and every export
// are built from the SAME rows by toFormerResidentExport(), so a download is
// exactly what is on screen.
// ─────────────────────────────────────────────────────────────────────────────

const placementGate = (auth) =>
  canViewPlacementReports(auth?.functionalRole, auth?.platformRole, auth?.additionalRoles || [], auth?.tabAccess || []);

export const PLACEMENT_REPORT_TYPES = [
  { id: "agent_performance", label: "Agent Performance", group: "Placement", canRun: placementGate },
  { id: "former_residents",  label: "Former Residents",  group: "Placement", canRun: placementGate },
  // Executives only (primary role), on top of the tab gate; the database function enforces the same list.
  { id: OVERSEER_ACCOUNTABILITY_REPORT_ID, label: "Overseer accountability", group: "Executive",
    canRun: (auth) => placementGate(auth) && overseerAccountabilityGate(auth) },
];

export const DEFAULT_PLACEMENT_REPORT = "agent_performance";

/** Reports this seat may run, in picker order. */
export function allowedPlacementReports(auth) {
  return PLACEMENT_REPORT_TYPES.filter((r) => r.canRun(auth));
}

/** The report to show: the ?report= value when allowed, else the first allowed one. */
export function resolvePlacementReport(requested, auth) {
  const allowed = allowedPlacementReports(auth);
  return (allowed.find((r) => r.id === requested) || allowed[0] || null)?.id ?? null;
}

// ── Former Residents ────────────────────────────────────────────────────────

export const DEFAULT_RANGE_DAYS = 60;
export const NO_CONTACT = "No contact on file";
export const DATE_NOT_RECORDED = "Date not recorded";
export const HOME_NOT_RECORDED = "Home not recorded";

function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The default "last 60 days" range, Pacific. Display only; the server computes the same window. */
export function defaultRange(today = todayLA()) {
  return { from: addDays(today, -DEFAULT_RANGE_DAYS), to: today };
}

/**
 * RPC arguments for a filter state.
 *   mode "last60" → server default window; "custom" → from/to; "all" → all time.
 */
export function formerResidentsRpcArgs({ mode, from, to, includeDeceased }) {
  const base = { p_include_deceased: !!includeDeceased };
  if (mode === "all") return { ...base, p_all_time: true, p_from: null, p_to: null };
  if (mode === "custom") return { ...base, p_all_time: false, p_from: from || null, p_to: to || null };
  return { ...base, p_all_time: false, p_from: null, p_to: null };
}

export function residentName(r) {
  return [r?.first_name, r?.last_name].map((s) => String(s || "").trim()).filter(Boolean).join(" ");
}

export function homeLabel(r) {
  if (!r?.home_name) return HOME_NOT_RECORDED;
  return r.llc_name ? `${r.home_name} (${r.llc_name})` : r.home_name;
}

export function hasContact(r) {
  return !!(r?.responsible_party_name || r?.responsible_party_phone || r?.responsible_party_email);
}

const NOTE_TYPE_LABELS = {
  care: "Care",
  administrative: "Administrative",
  internal: "Internal",
  billing_general: "Billing",
  billing_collections: "Collections",
};

export function noteTypeLabel(t) {
  return NOTE_TYPE_LABELS[t] || (t ? String(t).replace(/_/g, " ") : "Note");
}

/** One line per note, discharge-related notes first (the server already orders them). */
export function notesText(notes) {
  return (Array.isArray(notes) ? notes : [])
    .map((n) => `[${noteTypeLabel(n.note_type)}${n.created_at ? ` ${String(n.created_at).slice(0, 10)}` : ""}] ${String(n.body || "").trim()}`)
    .join("\n");
}

export const FORMER_RESIDENT_HEADERS = [
  "Name", "Home left", "Discharge date", "Discharge type", "Discharge reason", "Notes",
  "Family / responsible party", "Relationship", "Phone", "Email", "Days since discharge",
];

/** Headers + rows for CSV / Excel / PDF — the rows currently on screen, in screen order. */
export function toFormerResidentExport(rows) {
  return {
    headers: FORMER_RESIDENT_HEADERS,
    rows: (rows || []).map((r) => {
      const contact = hasContact(r);
      return [
        residentName(r),
        homeLabel(r),
        r.discharge_date || DATE_NOT_RECORDED,
        r.discharge_type || "",
        r.discharge_reason || "",
        notesText(r.notes),
        contact ? (r.responsible_party_name || "") : NO_CONTACT,
        contact ? (r.responsible_party_relationship || "") : "",
        contact ? (r.responsible_party_phone || "") : "",
        contact ? (r.responsible_party_email || "") : "",
        r.days_since_discharge ?? "",
      ];
    }),
  };
}

export const formerResidentsQueryKey = (args) => ["placement-report-former-residents", args];

/**
 * What the Former Residents screen shows. Exactly one state at a time:
 *   "incomplete" — custom range missing a date (only the prompt)
 *   "loading"    — the call is running
 *   "error"      — the call failed (only the red message; never a count or the empty box)
 *   "empty"      — the call succeeded with zero rows (count "0 residents" + the empty box)
 *   "rows"       — the call succeeded with rows
 */
export function formerResidentsView({ customIncomplete, isLoading, error, rows }) {
  if (customIncomplete) return "incomplete";
  if (error) return "error";
  if (isLoading) return "loading";
  return (rows || []).length === 0 ? "empty" : "rows";
}

// ── Former Residents column filters (screen only) ──────────────────────────
// Filters only NARROW the rows the database function returned: every helper
// below returns a subset of its input, in input order. They cannot add a row,
// so they cannot bring back a deceased or do-not-readmit resident that the
// function left out. A multi-select's selection is `null` (everything — the
// default, so the default view is unfiltered) or an explicit array of values.

export const NOT_RECORDED_TYPE = "__not_recorded__";
export const CONTACT_YES = "has_contact";
export const CONTACT_NO = "no_contact";

export const EMPTY_FILTERS = Object.freeze({
  types: null, homes: null, contact: null, name: "", reason: "", notes: "",
});

export const typeValue = (r) => (r?.discharge_type ? String(r.discharge_type) : NOT_RECORDED_TYPE);
export const typeLabel = (v) =>
  v === NOT_RECORDED_TYPE ? "Not recorded" : String(v).charAt(0).toUpperCase() + String(v).slice(1).replace(/_/g, " ");
export const contactValue = (r) => (hasContact(r) ? CONTACT_YES : CONTACT_NO);

function countBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) m.set(keyFn(r), (m.get(keyFn(r)) || 0) + 1);
  return m;
}

/**
 * Options (with counts) for the three multi-selects, from the loaded rows.
 * "Deceased" is listed only when Include deceased is ticked.
 */
export function formerResidentFilterOptions(rows, { includeDeceased } = {}) {
  const list = rows || [];
  const types = [...countBy(list, typeValue)]
    .filter(([v]) => includeDeceased || v !== "deceased")
    .map(([value, count]) => ({ value, label: typeLabel(value), count }))
    .sort((a, b) => (a.value === NOT_RECORDED_TYPE) - (b.value === NOT_RECORDED_TYPE) || a.label.localeCompare(b.label));
  const homes = [...countBy(list, homeLabel)]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => (a.value === HOME_NOT_RECORDED) - (b.value === HOME_NOT_RECORDED) || a.label.localeCompare(b.label));
  const byContact = countBy(list, contactValue);
  const contact = [
    { value: CONTACT_YES, label: "Has contact", count: byContact.get(CONTACT_YES) || 0 },
    { value: CONTACT_NO, label: NO_CONTACT, count: byContact.get(CONTACT_NO) || 0 },
  ];
  return { types, homes, contact };
}

const contains = (hay, needle) => String(hay || "").toLowerCase().includes(String(needle || "").trim().toLowerCase());
const picked = (sel, v) => sel === null || sel === undefined || sel.includes(v);

export function isFormerResidentFilterActive(f = EMPTY_FILTERS) {
  return f.types != null || f.homes != null || f.contact != null
    || !!String(f.name || "").trim() || !!String(f.reason || "").trim() || !!String(f.notes || "").trim();
}

/** The rows to show: a subset of `rows`, same order. Deceased-type rows never pass without the box. */
export function applyFormerResidentFilters(rows, f = EMPTY_FILTERS, { includeDeceased } = {}) {
  return (rows || []).filter((r) =>
    (includeDeceased || (!r.is_deceased && typeValue(r) !== "deceased"))
    && picked(f.types, typeValue(r))
    && picked(f.homes, homeLabel(r))
    && picked(f.contact, contactValue(r))
    && (!String(f.name || "").trim() || contains(residentName(r), f.name))
    && (!String(f.reason || "").trim() || contains(r.discharge_reason, f.reason))
    && (!String(f.notes || "").trim() || contains(notesText(r.notes), f.notes)));
}

/** What CSV / Excel / PDF receive: the filtered rows currently on screen. */
export function formerResidentsExportPayload(rows, filters, opts) {
  return toFormerResidentExport(applyFormerResidentFilters(rows, filters, opts));
}
