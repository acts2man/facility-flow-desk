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
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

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

// Ops / supervisor tier: sees every home's attendance alerts. Matches the
// pay-rate tier that already reaches the Attendance Exceptions payroll report
// (canViewPayRates), so the two attendance surfaces share one audience.
export const ATTENDANCE_SUPERVISOR_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
]);

// True when the viewer is an ops supervisor (or a bare platform admin with no
// functional role) — they bypass the per-row role gate and the home scope.
export function isAttendanceSupervisor(functionalRole, additionalRoles = [], platformRole) {
  if (!functionalRole && platformRole === "admin") return true;
  if (ATTENDANCE_SUPERVISOR_ROLES.has(functionalRole)) return true;
  return (additionalRoles || []).some((r) => ATTENDANCE_SUPERVISOR_ROLES.has(r));
}

// Does this alert row's role targeting admit the viewer? Follows the row's
// assigned_role + notify_roles exactly; never broadens. Supervisors are handled
// by the caller (they skip this gate entirely).
export function roleMatchesAlert(alert, roles = []) {
  const allowed = new Set(
    [alert?.assigned_role, ...(alert?.notify_roles || [])].filter(Boolean),
  );
  if (allowed.size === 0) return false;
  return (roles || []).some((r) => allowed.has(r));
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
  const rows = await base44.entities.SystemAlert.filter(query, "-triggered_at", 1000);
  return Array.isArray(rows) ? rows : [];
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
