// Honest, evidence-based milestone display for ticket runs.
// Fractions mean "confirmed pipeline milestones", NOT estimated time or percent fixed.
export const PIPELINE_STEPS = Object.freeze([
  "Sent to Claude", "Investigating", "Assessment returned", "Implementing", "Draft PR",
]);

const LIVE = new Set(["reserved","sent","accepted","investigating","in_progress","assessed","pr_ready"]);
const STALLED = new Set(["failed","needs_info","blocked","superseded"]);
const safe = (s) => typeof s === "string" ? s : "";

export function ticketProgress(row) {
  const link = row?.link || {};
  const status = safe(link.status);
  const kind = safe(link.kind);
  const assessment = row?.assessment && typeof row.assessment === "object" ? row.assessment : null;
  const hasAssessment = !!(assessment?.classification && assessment?.recommendation);
  const hasPr = Number.isInteger(link.pr_number) && link.pr_number > 0 || !!(link.pr_url || row?.draft_pr_url);
  const implementing = kind === "implement" && (["accepted","investigating","in_progress","pr_ready"].includes(status) || hasPr);
  let reached = 0;
  if (link.issue_number || ["reserved","sent","accepted","investigating","assessed","in_progress","pr_ready"].includes(status)) reached = 1;
  if (["investigating","assessed","in_progress","pr_ready"].includes(status) || hasAssessment || implementing || hasPr) reached = Math.max(reached,2);
  if (hasAssessment || implementing || hasPr) reached = Math.max(reached,3);
  if (implementing || hasPr) reached = Math.max(reached,4);
  if (hasPr) reached = 5;

  const blocked = STALLED.has(status) || !!row?.open_question || row?.engineering_status === "needs_clarification" ||
    !!row?.plan_awaiting_approval || !!row?.protected_review && hasAssessment && !hasPr;
  const finishedAssessmentOnly = kind === "assess" && (status === "assessed" || hasAssessment) && !implementing && !hasPr;
  const label = hasPr
    ? link.pr_merged ? "PR merged — deployment not confirmed here" : "Draft PR opened — tests and release still require verification"
    : blocked ? row?.protected_review && hasAssessment ? "Assessment returned — protected change requires review" : row?.plan_awaiting_approval ? "Plan waiting for review" : "Blocked or needs input"
    : implementing ? "Claude Code implementing"
    : finishedAssessmentOnly ? "Assessment returned — awaiting eligible implementation"
    : status === "investigating" ? "Claude Code investigating"
    : status === "accepted" ? "Claude Code accepted"
    : status === "sent" ? "Sent — waiting for Claude Code"
    : status === "reserved" ? "Preparing GitHub assignment"
    : row?.unsent ? "Not sent to Claude Code" : "Waiting for update";

  const testLabel = !hasPr ? null
    : link.tests_state === "passed" ? "Tests passed"
    : link.tests_state === "failed" ? "Tests failed"
    : "Tests not reported";
  return {
    reached, total: PIPELINE_STEPS.length, label, testLabel,
    blocked, finishedAssessmentOnly, hasPr, status, active: LIVE.has(status) || finishedAssessmentOnly || blocked,
    lastEvent: link.last_event_at || row?.updated_at || null,
    issueUrl: safe(link.issue_url), prUrl: safe(link.pr_url || row?.draft_pr_url),
  };
}

export function activeTicketRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(r => !!r?.ticket_id && !!r?.link && (
      ticketProgress(r).active || !!r?.link?.pr_url
    ))
    .sort((a,b) => new Date(b.link?.last_event_at || b.updated_at || 0) - new Date(a.link?.last_event_at || a.updated_at || 0))
    .slice(0,25);
}
