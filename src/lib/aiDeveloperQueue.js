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
