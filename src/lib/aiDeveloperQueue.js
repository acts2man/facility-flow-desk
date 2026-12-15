// Presentation rules for the AI Developer queue. The queue holds every engineering request, whether it came from an escalated Help & Support
// ticket or was typed by the administrator, as rows of ai_developer_engineering_overview(). Nothing here invents a state: sections are decided
// only from facts the database recorded (messages, approvals, verified GitHub events).

export const SECTIONS = [
  { key: "needs_answer", title: "Questions waiting for your answer", empty: "Nothing is waiting on you." },
  { key: "plan_approval", title: "Plans awaiting your approval", empty: "No plan is waiting." },
  { key: "new", title: "New assignments (not yet sent to GitHub)", empty: "No new assignments." },
  { key: "active", title: "Engineering activity", empty: "Nothing is being worked on." },
  { key: "results", title: "Findings, test results and draft pull requests", empty: "No results yet." },
];

const ACTIVE_LINK = ["reserved", "sent", "accepted", "investigating", "in_progress"];

/** The first section a row belongs to, most urgent first. */
export function sectionOf(row) {
  const link = row?.link ?? null;
  if (row?.open_question || link?.status === "needs_info" || row?.engineering_status === "needs_clarification") return "needs_answer";
  if (row?.plan_awaiting_approval) return "plan_approval";
  if (row?.unsent) return "new";
  if (link && ACTIVE_LINK.includes(link.status)) return "active";
  if (link?.pr_url || row?.draft_pr_url || link?.tests_state !== undefined || row?.latest_finding || link?.status === "plan_proposed" || link?.status === "pr_ready") return "results";
  return "active";
}

export function groupQueue(rows) {
  const out = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const r of Array.isArray(rows) ? rows : []) out[sectionOf(r)].push(r);
  return out;
}

/** Test and protected-code results exactly as GitHub Actions reported them; "not reported" when it has not. */
export function testsText(link) {
  if (!link?.pr_number) return null;
  if (link.tests_state === "passed") return "Tests passed";
  if (link.tests_state === "failed") return "Tests FAILED";
  return "Tests not reported yet";
}
export function policyText(link) {
  if (link?.policy_state === "protected") return "Protected files changed: human review required";
  if (link?.policy_state === "clean") return "No protected files changed";
  return null;
}
export const sourceText = (row) => (row?.source === "direct" ? "Direct assignment" : row?.ticket_number ? `Support ticket ${row.ticket_number}` : "Support ticket");

/** A direct assignment must be described, but not carry obvious personal data: the server scans again before anything reaches GitHub. */
export function validateAssignment({ title, request }) {
  const t = String(title ?? "").trim(); const r = String(request ?? "").trim();
  if (t.length < 3 || t.length > 200) return "Give the assignment a title (3 to 200 characters).";
  if (r.length < 10) return "Describe the work in a few sentences.";
  if (r.length > 4000) return "Keep the description under 4000 characters.";
  return null;
}

/** Describe the active blocker and its next action from the same evidence. */
export function holdAction(row) {
  const link = row?.link;
  if (!row || ["resolved", "closed", "archived"].includes(row.ticket_status) ||
      row.engineering_status === "closed" || link?.release_state === "deployed") return null;
  const questions = row.assessment?.questions?.join(" ");
  const clarification = { target: "questions", label: "See what information is needed" };
  if (row.open_question || link?.status === "needs_info" || row.engineering_status === "needs_clarification") {
    return { ...clarification, reason: row.open_question || questions || "The AI Developer needs clarification." };
  }
  if (row.plan_awaiting_approval || link?.status === "plan_proposed") {
    return { target: "plan", label: "Review proposed plan", reason: "Review the proposed plan." };
  }
  if (questions) return { ...clarification, reason: questions };
  if (link?.kind === "assess" && row.assessment?.recommendation === "training_reply" && !link.pr_number) return null;
  if (link?.tests_state === "failed") {
    return { target: "details", label: "Review failed checks", reason: "The latest checks failed." };
  }
  if (["deploy_failed", "health_failed"].includes(link?.release_state)) {
    return { target: "details", label: "Review deployment", reason: "Deployment needs attention." };
  }
  if ((row.protected_review && (row.assessment?.classification || link?.kind !== "assess")) ||
      row.assessment?.protected_area || link?.policy_state === "protected") {
    return { target: "protection", label: "Review protection decision", reason: "Review the protected change." };
  }
  if (link?.release_state === "blocked") {
    return { target: "details", label: "Review release blocker", reason: "Automatic release is blocked." };
  }
  if (link?.status === "blocked" || link?.status === "failed") {
    return { target: "details", label: "Review blocker", reason: "The latest assignment needs attention." };
  }
  return null;
}

/** Every target holdAction can return. Each one must have a concise inline panel. */
export const HOLD_TARGETS = ["questions", "plan", "protection", "details"];

/**
 * Which compact view the thread panel shows for a hold, so a held ticket states
 * its decision under its own row instead of opening the full thread at the
 * bottom of the page. Exactly one is true for every target in HOLD_TARGETS.
 */
export function compactPanelProps(target) {
  return {
    compactClarification: target === "questions",
    compactProtection: target === "protection",
    compactPlan: target === "plan",
    compactDetails: target === "details",
  };
}

export const holdReason = (row) => holdAction(row)?.reason ?? null;

/** Both views combine the same assessment, release and engineering-thread signals. */
export function mergeTicketQueueRows(ticketRows, engineeringRows) {
  const byId = new Map((Array.isArray(engineeringRows) ? engineeringRows : []).map(row => [row.id, row]));
  for (const ticket of Array.isArray(ticketRows) ? ticketRows : []) {
    const engineering = byId.get(ticket.id);
    byId.set(ticket.id, engineering ? { ...engineering, ...ticket, assessment: { ...ticket.assessment, ...engineering.assessment } } : ticket);
  }
  return byId;
}
