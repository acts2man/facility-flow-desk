// Presentation rules for the CRM -> GitHub engineering handoff. The status vocabulary mirrors supabase/functions/_shared/githubHandoff.ts
// (a test fails if the two drift). Nothing here computes a status: it only words facts the database recorded from verified GitHub events.

export const STATUS_TEXT = {
  reserved: "Preparing the GitHub assignment",
  sent: "Sent to GitHub - waiting for Claude Code to pick it up",
  accepted: "Assignment accepted",
  investigating: "Investigating",
  needs_info: "Waiting for clarification",
  plan_proposed: "Plan proposed",
  protected_review: "Requires protected-code review",
  in_progress: "Development underway",
  pr_ready: "Draft PR ready",
  closed: "Closed on GitHub",
  failed: "Could not be sent to GitHub",
  superseded: "Replaced by a newer assignment",
};

/** Where a status came from: the honest label shown next to it. */
export const SOURCE_TEXT = {
  crm: "recorded by the CRM",
  claude_code_label: "reported by the Claude Code run (a label it set)",
  claude_code_comment: "reported by the Claude Code run (a comment it posted)",
  github_pull_request: "verified by GitHub (pull request event)",
  github_issue: "verified by GitHub (issue event)",
};

export const LIVE = ["reserved", "sent", "accepted", "investigating", "needs_info", "plan_proposed", "in_progress", "pr_ready"];

// The statuses public.ai_developer_github_abandon will actually supersede
// (20261109214500_ai_developer_github_handoff.sql):
//
//   where status in ('reserved', 'sent', 'accepted', 'investigating',
//                    'needs_info', 'plan_proposed', 'in_progress', 'pr_ready')
//
// which is exactly LIVE. It is aliased rather than re-listed so the button and
// the RPC cannot drift.
//
// WHY THIS EXISTS: GithubHandoffPanel hard-coded a SHORTER list that left out
// `plan_proposed`, `needs_info` and `pr_ready`, so "mark abandoned" was hidden
// at precisely the statuses where a run gets stuck. On 2026-12-02 TKT-01027,
// TKT-01039 and TKT-01056 each sat on a `plan_proposed` implementation link
// whose original reason to stop had since been fixed, and there was no way
// forward from any surface: `ai_dev_implement_candidates` skips a thread that
// already has an implement link, `ai_developer_request_reassessment` refuses a
// thread with no protection and no open questions ("only idle assessments with
// protection or open questions can be reassessed"), and the one control that
// would have released them was not rendered.
export const ABANDONABLE = LIVE;

/** What the panel shows for one assignment. Tests / policy appear ONLY when GitHub Actions reported them. */
export function describeLink(link) {
  const chips = [];
  if (link.protected_review_required) chips.push({ text: STATUS_TEXT.protected_review, tone: "rose", source: "protected modules are plan-only" });
  if (link.tests_state === "passed") chips.push({ text: "Tests passed", tone: "emerald", source: "GitHub Actions check" });
  if (link.tests_state === "failed") chips.push({ text: "Tests failed", tone: "rose", source: "GitHub Actions check" });
  if (link.policy_state === "protected") chips.push({ text: "Pull request changes protected files", tone: "rose", source: "GitHub Actions check" });
  if (link.issue_modified) chips.push({ text: "Issue text was edited after it was sent", tone: "amber", source: "GitHub issue event" });
  if (link.pr_merged) chips.push({ text: "Merged on GitHub", tone: "slate", source: "pull request event" });
  return { headline: STATUS_TEXT[link.status] || link.status, source: SOURCE_TEXT[link.status_source] || "", chips };
}

/** Which assignment the administrator may send next (the database enforces the same rules). */
export function availableKinds({ thread, links }) {
  if (!thread || thread.engineering_status === "closed") return [];
  const real = (links || []).filter((l) => l.status !== "failed");
  const last = real[0]; // newest first
  if (!last) return ["initial"];
  const kinds = [];
  if (["needs_info", "plan_proposed", "pr_ready", "closed"].includes(last.status)) kinds.push("followup");
  if (!thread.protected_review && thread.engineering_status === "plan_approved" && ["needs_info", "plan_proposed", "pr_ready", "closed"].includes(last.status)) kinds.push("implement");
  return kinds;
}

export const KIND_TEXT = {
  initial: { label: "Send to Claude Code", help: "One approval. For ordinary work Claude Code investigates, implements, tests and opens a DRAFT pull request by itself; protected areas (billing, payroll, access control) are plan-only." },
  followup: { label: "Send my answers (continue)", help: "A new assignment that continues the previous one with what you wrote in the thread; ordinary work continues autonomously." },
  implement: { label: "Send the approved plan for implementation", help: "Claude Code implements the approved plan on a claude/ branch and opens a DRAFT pull request. Never available for protected modules." },
};
