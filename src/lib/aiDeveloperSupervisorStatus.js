/** Supervisor status is evidence of a GitHub check, not evidence Claude is running. */
export function supervisorStatus(row, supervisor, nowMs = Date.now()) {
  const eventMs = Date.parse(row?.link?.last_event_at || row?.updated_at || "");
  const checkMs = Date.parse(supervisor?.last_checked_at || "");
  const eventAge = Number.isFinite(eventMs) ? Math.max(0, nowMs-eventMs) : null;
  const checkAge = Number.isFinite(checkMs) ? Math.max(0, nowMs-checkMs) : null;
  const inFlight = ["sent","accepted","investigating","in_progress","pr_ready"].includes(row?.link?.status);
  if (!inFlight) return { kind: "finished", text: null };
  if (Number(supervisor?.consecutive_errors) >= 2)
    return { kind: "error", text: "GitHub supervision has failed repeatedly; engineering follow-up needed" };
  if (checkAge === null)
    return { kind: "not_checked", text: "Supervisor has not checked this issue yet" };
  if (checkAge > 12*60000)
    return { kind: "supervisor_stale", text: "Supervisor check is overdue — status cannot be confirmed" };
  if (eventAge !== null && eventAge > 20*60000)
    return { kind: "no_new_event", text: "Supervisor checked GitHub; no new agent activity was found (possible stalled run)" };
  return { kind: "checked", text: "Supervisor checked GitHub and synchronized available updates" };
}
