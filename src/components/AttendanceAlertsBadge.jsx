import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import {
  fetchAttendanceAlerts,
  attendanceAlertVisible,
  useAttendanceAlertScope,
} from "@/lib/attendanceAlertsData";

/**
 * AttendanceAlertsBadge
 * Sidebar badge for the "Attendance Alerts" nav item. Counts UNRESOLVED
 * attendance alerts (system_alert, workforce domain) that are visible to the
 * current viewer — role-gated by the row's assigned_role / notify_roles and
 * scoped to the viewer's homes (see useAttendanceAlertScope). A Home Director
 * therefore sees only their own homes' count, never a global one.
 *
 * Hidden entirely at zero (returns null — never renders "0"), matching
 * AlertBadge / TasksNavBadge.
 *
 * Shares the ["attendance-alerts", false] react-query key with the page's
 * unresolved view, so resolving an alert on the page (which invalidates
 * ["attendance-alerts"]) refreshes this count with no reload.
 */
export default function AttendanceAlertsBadge() {
  const scope = useAttendanceAlertScope();

  const { data: alerts = [] } = useQuery({
    queryKey: ["attendance-alerts", false],
    queryFn: () => fetchAttendanceAlerts({ includeResolved: false }),
    enabled: scope.isReady,
    staleTime: 5000,
  });

  if (!scope.isReady) return null;

  const visible = alerts.filter((a) => attendanceAlertVisible(a, scope));
  const count = visible.length;
  if (!count) return null;

  const hasCritical = visible.some((a) => a.severity === "critical");
  const badgeClass = hasCritical
    ? "bg-red-100 text-red-700"
    : "bg-yellow-100 text-yellow-700";

  return (
    <Badge className={`text-xs border-0 ml-auto ${badgeClass}`}>
      {count}
    </Badge>
  );
}
