import { canViewPlacementReports } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";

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
