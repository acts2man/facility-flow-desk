// ============================================================================
// useCoverageAlertEmails — where the Team Lead email actually fires from.
//
// The send itself, and every guarantee about sending ONCE, lives in
// lib/attendanceAlertEmails.js. This hook only decides WHEN to look.
//
// It is mounted in two places on purpose:
//   • AttendanceAlertsBadge — the sidebar, mounted on every authenticated page,
//     so a coverage alert raised while someone is anywhere in the CRM goes out
//     within seconds rather than waiting for somebody to open the alerts page.
//   • AttendanceAlerts       — the page itself, so it still fires for a viewer
//     who deep-links straight in.
//
// Both share the ["attendance-alerts", false] React Query key, so this costs no
// extra fetch, and the row-level compare-and-swap in sweepCoverageAlertEmails
// means the double mount cannot produce a double send.
//
// NOT while impersonating. "View As" is a read-only lens for seeing what
// another user sees; an executive checking a Home Director's view must not
// cause outbound mail. Every other action in the app is disabled under
// isReadOnly and this one is no different.
// ============================================================================

import { useEffect, useRef } from "react";
import { useAuth } from "@/lib/AuthContext";
import { sweepCoverageAlertEmails } from "@/lib/attendanceAlertEmails";

export function useCoverageAlertEmails(alerts, { enabled = true } = {}) {
  const { isReadOnly } = useAuth();
  // One sweep at a time within this tab. The DB claim already prevents double
  // sends; this just stops a refetch from stacking overlapping passes.
  const running = useRef(false);

  useEffect(() => {
    if (!enabled || isReadOnly) return;
    if (!Array.isArray(alerts) || alerts.length === 0) return;
    if (running.current) return;

    let cancelled = false;
    running.current = true;
    sweepCoverageAlertEmails(alerts).finally(() => {
      if (!cancelled) running.current = false;
    });
    return () => { cancelled = true; running.current = false; };
  }, [alerts, enabled, isReadOnly]);
}

export default useCoverageAlertEmails;
