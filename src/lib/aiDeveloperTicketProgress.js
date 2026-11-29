// Honest, evidence-based milestone display for ticket runs.
// Milestones come from recorded events. The percentage estimates progress within a stage.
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
  const complete = ["resolved", "closed"].includes(row?.ticket_status) || link.release_state === "deployed";
  const label = complete ? (link.release_state === "deployed" ? "Deployment verified" : "Ticket resolved")
    : hasPr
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
    complete, blocked: !complete && blocked, finishedAssessmentOnly, hasPr, status, active: LIVE.has(status) || finishedAssessmentOnly || blocked,
    lastEvent: link.last_event_at || row?.updated_at || null,
    issueUrl: safe(link.issue_url), prUrl: safe(link.pr_url || row?.draft_pr_url),
  };
}

export function ticketCompletion(row, progress, now) {
  if (progress.complete) return { percent: 100, moving: false };

  const link = row.link || {};
  const elapsed = now - Date.parse(progress.lastEvent);
  let percent = [0, 5, 15, 40, 55, 75][progress.reached];
  let next = percent;
  let duration = 0;

  if (link.pr_merged || link.release_state === "merged") {
    percent = 94;
    next = 99;
    duration = 120_000;
  } else if (progress.hasPr && link.tests_state === "passed") {
    percent = 88;
    if (link.release_state === "verifying") {
      next = 93;
      duration = 90_000;
    }
  } else if (progress.hasPr && (link.tests_state === "none" || link.tests_state === "pending")) {
    next = 87;
    duration = 180_000;
  } else if (link.kind === "implement" && ["accepted", "investigating", "in_progress"].includes(progress.status)) {
    percent = progress.status === "accepted" ? 55 : progress.status === "investigating" ? 60 : 65;
    next = progress.status === "accepted" ? 59 : progress.status === "investigating" ? 64 : 74;
    duration = 120_000;
  } else if (link.kind === "assess" && !progress.finishedAssessmentOnly) {
    if (progress.status === "accepted") {
      next = 14;
      duration = 60_000;
    } else if (progress.status === "investigating") {
      next = 39;
      duration = 180_000;
    }
  }

  if (next <= percent || !duration || !Number.isFinite(elapsed) || progress.blocked ||
      link.tests_state === "failed" && !link.pr_merged ||
      link.policy_state === "protected" && !link.pr_merged ||
      ["deploy_failed", "health_failed"].includes(link.release_state) ||
      link.release_state === "blocked" && !link.pr_merged) {
    return { percent, moving: false };
  }

  const fraction = Math.min(1, Math.max(0, elapsed) / duration);
  return {
    percent: percent + Math.floor((next - percent) * fraction),
    moving: elapsed < duration,
  };
}

export function activeTicketRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(r => !!r?.ticket_id && !!r?.link && (
      ticketProgress(r).complete || ticketProgress(r).active || !!r?.link?.pr_url
    ))
    .sort((a,b) => new Date(b.link?.last_event_at || b.updated_at || 0) - new Date(a.link?.last_event_at || a.updated_at || 0))
    .slice(0,25);
}
