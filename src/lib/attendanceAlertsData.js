// ============================================================================
// Attendance Alerts — read-only data + viewer scoping.
//
// Attendance alerts are written to `system_alert` by the Postgres trigger
// raise_attendance_alert() on schedule_assignment (alert_domain = 'workforce',
// alert_type in no_call_no_show / caregiver_absent / caregiver_late). This
// module ONLY reads those rows and resolves them — it never creates alerts and
// never touches the trigger or any cron job.
//
// Visibility model (deliberately narrow — never widened):
//   - The row carries assigned_role (always 'home_director' today) and an
//     optional notify_roles[]. A viewer sees a row only if one of their roles
//     is in {assigned_role} ∪ notify_roles — UNLESS they are an ops supervisor
//     (see ATTENDANCE_SUPERVISOR_ROLES), who sees every home's alerts.
//   - Home scope: supervisors + platform admin see all homes; every other
//     viewer is restricted to the facilities in their user_facility_access
//     rows. This is why a Home Director never gets a global count: home_director
//     is NOT a FACILITY_SCOPED_ROLES member, so useFacilityAccess() would report
//     "all homes" — we read user_facility_access directly instead.
// ============================================================================
import { filterAll } from "@/lib/paginatedFetch";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { laDateOf } from "@/lib/dateLA";
import { noticeDays, isShortNotice } from "@/lib/unavailability";

// Domains that hold attendance alerts. The live trigger writes 'workforce';
// 'attendance' is accepted defensively so a future writer using that domain is
// picked up without another change here.
export const ATTENDANCE_ALERT_DOMAINS = ["workforce", "attendance"];

// The alert_types the trigger emits, with display label + severity-sort weight
// (higher = worse). Unknown/future types still render (fallback in the page).
export const ATTENDANCE_ALERT_TYPES = {
  no_call_no_show: { label: "No-Call No-Show", weight: 3 },
  caregiver_absent: { label: "Absent", weight: 2 },
  caregiver_late: { label: "Late", weight: 1 },
};

// Ops / supervisor tier: sees every home's attendance alerts.
//
// DELIBERATELY NOT WIDENED. This is a "sees ALL homes" predicate, and Team Leads
// (compliance_manager) / Home Directors are home-scoped everywhere else in
// Workforce (timecard approval, unavailability, payroll adjustments). Giving a
// Team Lead access to this page is a ROLE grant, not an all-homes grant — see
// ATTENDANCE_ROLE_PEERS below, which is where that is handled.
export const ATTENDANCE_SUPERVISOR_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
]);

// Roles a viewer additionally counts AS for the per-row targeting test below.
//
// THE PROBLEM: raise_attendance_alert() stamps assigned_role = 'home_director'
// on every row it writes, and notify_roles is empty. roleMatchesAlert therefore
// admitted exactly one non-supervisor role. A Team Lead (compliance_manager)
// could open /attendance-alerts — the route ACL and the Workforce tab grant both
// let them in — and every single row was filtered out, so the page reported
// "All clear — no open attendance alerts." That is the empty-state-as-denial bug
// class again: the reassuring message was inferred from a role mismatch, not
// read from an actual absence of alerts.
//
// A Team Lead is floor management over the same homes as the Home Director; a
// no-show at their home is theirs to action. So a Team Lead counts as a
// home_director recipient for TARGETING purposes only.
//
// This changes WHICH ROWS' targeting admits them. It does NOT change home scope:
// compliance_manager is absent from ATTENDANCE_SUPERVISOR_ROLES above, so
// allowedFacilityIds still resolves from their own user_facility_access rows and
// they see their own homes' alerts and no others.
const ATTENDANCE_ROLE_PEERS = {
  compliance_manager: ["home_director"],
};

// Expand a viewer's roles with the peer roles they count as. Pure and additive —
// it never removes a role, so every other viewer's set is byte-identical.
export function expandViewerRoles(roles = []) {
  const out = new Set();
  (roles || []).filter(Boolean).forEach((r) => {
    out.add(r);
    (ATTENDANCE_ROLE_PEERS[r] || []).forEach((p) => out.add(p));
  });
  return [...out];
}

// True when the viewer is an ops supervisor (or a bare platform admin with no
// functional role) — they bypass the per-row role gate and the home scope.
export function isAttendanceSupervisor(functionalRole, additionalRoles = [], platformRole) {
  if (!functionalRole && platformRole === "admin") return true;
  if (ATTENDANCE_SUPERVISOR_ROLES.has(functionalRole)) return true;
  return (additionalRoles || []).some((r) => ATTENDANCE_SUPERVISOR_ROLES.has(r));
}

// Does this alert row's role targeting admit the viewer? Follows the row's
// assigned_role + notify_roles exactly; never broadens THE ROW. Supervisors are
// handled by the caller (they skip this gate entirely).
//
// The viewer's own roles are expanded by expandViewerRoles first, so a Team Lead
// is admitted by a row targeted at home_director (see ATTENDANCE_ROLE_PEERS).
// Home scope is applied separately by attendanceAlertVisible and is unaffected.
export function roleMatchesAlert(alert, roles = []) {
  const allowed = new Set(
    [alert?.assigned_role, ...(alert?.notify_roles || [])].filter(Boolean),
  );
  if (allowed.size === 0) return false;
  return expandViewerRoles(roles).some((r) => allowed.has(r));
}

// Full visibility predicate: role gate (unless supervisor) AND home scope
// (null allowedFacilityIds = all homes).
export function attendanceAlertVisible(alert, { isSupervisor, roles, allowedFacilityIds }) {
  if (!isSupervisor && !roleMatchesAlert(alert, roles)) return false;
  if (Array.isArray(allowedFacilityIds) && !allowedFacilityIds.includes(alert.facility_id)) {
    return false;
  }
  return true;
}

// ── Viewer scope hook ────────────────────────────────────────────────────────
// Returns { isReady, isSupervisor, roles, allowedFacilityIds }.
//   allowedFacilityIds === null  → all homes (supervisor / platform admin)
//   allowedFacilityIds === [ids] → only these facilities (their homes; may be
//                                  empty, meaning "no homes assigned" → sees none)
export function useAttendanceAlertScope() {
  const { user, functionalRole, additionalRoles = [], isAuthReady } = useAuth();
  const platformRole = user?.role;
  const supervisor = isAttendanceSupervisor(functionalRole, additionalRoles, platformRole);
  const roles = [functionalRole, ...(additionalRoles || [])].filter(Boolean);

  // Only non-supervisors need their home set; supervisors see all homes so we
  // skip the fetch. Gated on isAuthReady + a resolved email so it never fires
  // with a half-loaded identity.
  const email = user?.email || null;
  const { data: facilityIds, isLoading } = useQuery({
    queryKey: ["attendance-alert-scope", email],
    queryFn: async () => {
      const rows = await base44.entities.UserFacilityAccess.filter({ user_email: email });
      return (Array.isArray(rows) ? rows : [])
        .map((r) => r.facility_id)
        .filter(Boolean);
    },
    enabled: !!isAuthReady && !supervisor && !!email,
    staleTime: 5 * 60 * 1000,
  });

  const ready = !!isAuthReady && (supervisor || !isLoading);

  return {
    isReady: ready,
    isSupervisor: supervisor,
    roles,
    allowedFacilityIds: supervisor ? null : (facilityIds || []),
  };
}

// ── Fetch (read-only) ────────────────────────────────────────────────────────
// Newest first. When includeResolved is false (default) returns only unresolved
// rows; when true returns both. Row-level visibility filtering is applied by the
// caller with the scope from useAttendanceAlertScope().
export async function fetchAttendanceAlerts({ includeResolved = false } = {}) {
  const query = { alert_domain: { $in: ATTENDANCE_ALERT_DOMAINS } };
  if (!includeResolved) query.resolved_at = null;
  const rows = await filterAll("SystemAlert", query, "-triggered_at");
  return Array.isArray(rows) ? rows : [];
}

// ── Notice dates (read-only) ─────────────────────────────────────────────────
// An unavailability_notice alert carries the caregiver's dates ONLY inside its
// prose description ("... is unavailable Aug 14 - Aug 16 (3 days, 8 days
// notice)"). system_alert has no date column to sort on, and parsing that
// sentence back out would be a second, silently-drifting source of truth.
//
// So the dates are read from the row the alert points AT: source_entity_type =
// 'time_off', source_entity_id = the time_off id. That is the same table
// /unavailability reads, so the two pages can never disagree about when a
// caregiver is out.
//
// Returns { [alert.id]: { startsOn, endsOn, noticeDays, shortNotice } }.
// Best-effort: on any failure it returns {} and the page falls back to
// triggered_at ordering with no date shown — a lookup problem must not blank
// the section.
export async function fetchNoticeDetails(alerts) {
  const byTimeOffId = new Map();
  (alerts || []).forEach((a) => {
    if (a?.source_entity_type === "time_off" && a?.source_entity_id) {
      byTimeOffId.set(String(a.source_entity_id), a.id);
    }
  });
  if (byTimeOffId.size === 0) return {};

  try {
    const { data, error } = await supabase
      .from("time_off")
      .select("id,starts_on,ends_on,requested_at,created_at")
      .in("id", [...byTimeOffId.keys()]);
    if (error) throw error;

    const out = {};
    (data || []).forEach((row) => {
      const alertId = byTimeOffId.get(String(row.id));
      if (!alertId) return;
      // Notice period is measured from the Pacific calendar day the caregiver
      // told us (requested_at, falling back to created_at for office-authored
      // rows) — never a UTC slice. Identical to decorateNotice() in
      // unavailabilityQueue.js, which is why both pages report the same
      // "N days notice".
      const submittedOn = laDateOf(row.requested_at || row.created_at);
      const days = noticeDays(row.starts_on, submittedOn);
      out[alertId] = {
        startsOn: row.starts_on || null,
        endsOn: row.ends_on || row.starts_on || null,
        noticeDays: days,
        shortNotice: isShortNotice(days),
      };
    });
    return out;
  } catch (e) {
    console.warn("[attendanceAlertsData] notice date lookup failed", e);
    return {};
  }
}

// ── Resolve (the only write) ─────────────────────────────────────────────────
// Stamps resolved_at + resolved_by (mirrors AlertCenter) plus optional
// resolved_notes. Never mutates any alert-generation field.
export async function resolveAttendanceAlert(alertId, { resolvedBy, notes } = {}) {
  const patch = {
    resolved_at: new Date().toISOString(),
    resolved_by: resolvedBy || null,
  };
  const trimmed = (notes || "").trim();
  if (trimmed) patch.resolved_notes = trimmed;
  return base44.entities.SystemAlert.update(alertId, patch);
}
