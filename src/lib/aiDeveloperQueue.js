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

/** A stored hold needs an administrator decision before work can advance. */
export function holdReason(row) {
  const link = row?.link;
  if (!row || ["resolved", "closed", "archived"].includes(row.ticket_status) ||
      row.engineering_status === "closed" || link?.release_state === "deployed") return null;
  if (row.open_question || link?.status === "needs_info" || row.engineering_status === "needs_clarification") {
    return row.open_question || "The AI Developer needs clarification.";
  }
  if (row.plan_awaiting_approval || link?.status === "plan_proposed") return "Review the proposed plan.";
  if (row.assessment?.questions?.length) return row.assessment.questions.join(" ");
  if (link?.tests_state === "failed") return "The latest checks failed.";
  if (["deploy_failed", "health_failed"].includes(link?.release_state)) return "Deployment needs attention.";
  if (row.protected_review || row.assessment?.protected_area || link?.policy_state === "protected" ||
      link?.release_state === "blocked") return "Review the protected change.";
  if (link?.status === "blocked" || link?.status === "failed") return "The latest assignment needs attention.";
  return null;
}

export function ticketNextAction(row) {
  const link = row.link;
  if (["resolved", "closed", "archived"].includes(row.ticket_status)) return null;
  if (link?.release_state === "deployed") {
    return row.ticket_id && row.ticket_status ? {
      title: "Reply and resolve",
      detail: "Open the support ticket, send a public reply explaining the change and where to find it, then select Mark Resolved.",
      readyToClose: true,
    } : null;
  }
  if (["deploy_failed", "health_failed"].includes(link?.release_state)) {
    return { title: "Check the deployment", detail: "Open the pull request and review the deployment or health check failure. Keep the ticket open until the fix is live." };
  }
  if (link?.pr_merged || link?.release_state === "merged") {
    return { title: "Confirm the production release", detail: "Check that the merged change is live before replying or resolving the ticket." };
  }
  if (link?.tests_state === "failed") {
    return { title: "Review the failed checks", detail: "Open the pull request, review its checks, and ask the AI Developer in the engineering thread to address the failure." };
  }
  if (link?.pr_url || row.draft_pr_url) {
    return { title: "Review the pull request", detail: "Open the linked pull request and review the change. Once it’s live, reply to the reporter and resolve the ticket." };
  }
  if (row.open_question || link?.status === "needs_info" || row.engineering_status === "needs_clarification") {
    return { title: "Answer the AI Developer’s question", detail: "Open the engineering thread below and post the answer. If the reporter needs to clarify, ask using Reply to reporter in the support ticket." };
  }
  if (row.assessment?.questions?.length) {
    return { title: "Clarify the request", detail: "Confirm the answer to the question above. Record the answer in the engineering thread, or include it in the reason when requesting reassessment." };
  }
  if (row.plan_awaiting_approval || link?.status === "plan_proposed") {
    return { title: "Review the proposed plan", detail: "Open the GitHub issue or engineering thread. Confirm the proposed change or record what needs to change. Keep the support ticket open while the work is pending." };
  }
  if (holdReason(row)) {
    return { title: "Record the next decision", detail: "Review the hold reason. Add the decision in the engineering thread, or request reassessment when new information changes the scope." };
  }
  return null;
}

export const REPORTER_REPLY_TEMPLATE =
  "Thanks for reporting this. [What changed] is now live. To use it, open [where to find it] and choose [what to do]. Please reply if you still run into the issue.";
