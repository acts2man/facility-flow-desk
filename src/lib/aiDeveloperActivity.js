// Pure presentation rules for the AI Developer's Activity Log and Follow-ups. No network, no clock of its own: the day
// is already a Pacific calendar date from the database (see ai_developer_activity.occurred_on), so nothing here may put
// it through `new Date()` and shift it (CLAUDE.md rule 10 - compare with todayLA(), never with the browser's today).
import { format, parseISO } from "date-fns";
import { todayLA } from "@/lib/dateLA";

export const GITHUB_REPO = "acts2man/facility-flow-desk";

/** What each recorded fact is called on screen. The database's `kind` is the contract; this is only the wording. */
export const ACTIVITY_KIND_LABEL = {
  assignment_sent: "Assignment sent",
  assessment_recorded: "Assessment",
  // The agent's assessment COMMENT, as distinct from the structured assessment parsed out of it: one real event, two
  // records, so they are labelled differently and only the structured one is counted as an assessment.
  assessment_posted: "Assessment posted",
  finding_posted: "Findings",
  question_posted: "Question",
  plan_proposed: "Plan proposed",
  protected_review: "Protected review",
  status_changed: "Status",
  tests_result: "Tests",
  policy_result: "Protected-code check",
  pr_opened: "Pull request",
  pr_ready: "Ready for review",
  pr_merged: "Merged",
  release_blocked: "Release held",
  deploy_verified: "Deployment verified",
  deploy_failed: "Deployment failed",
  health_failed: "Health check failed",
  followup_created: "Follow-up",
  // Progress recorded against an open follow-up: what was done, found, blocked or verified. It lives in this one log
  // rather than a parallel history, so the feed stays the single account of what happened.
  followup_progress: "Follow-up progress",
  followup_dispatched: "Follow-up dispatched",
  followup_resolved: "Follow-up closed",
  followup_cancelled: "Follow-up cancelled",
  followup_escalated: "Follow-up escalated",
  historical_note: "Recorded by an administrator",
};

export const kindLabel = (kind) => ACTIVITY_KIND_LABEL[kind] || "Activity";

/** Tone for the row's badge. `blocked` is deliberately not an error: it means a person has to look, not that it broke. */
export const OUTCOME_TONE = {
  success: "success",
  failure: "danger",
  blocked: "warning",
  pending: "info",
  info: "neutral",
};
export const outcomeTone = (outcome) => OUTCOME_TONE[outcome] || "neutral";

/**
 * Every link an entry can offer, built only from the typed references the database stored. Nothing is guessed: an
 * absent reference produces no link rather than a URL that 404s.
 */
export function activityLinks(item) {
  const r = item?.refs || {};
  const out = [];
  if (r.ticket_number) out.push({ label: r.ticket_number, href: `/support?ticket=${encodeURIComponent(r.ticket_number)}`, internal: true });
  if (Number.isInteger(r.issue_number)) {
    out.push({ label: `Issue #${r.issue_number}`, href: r.issue_url || `https://github.com/${GITHUB_REPO}/issues/${r.issue_number}` });
  }
  // The agent's own comment on that issue. Built in SQL only when the thread's issue is unambiguous, so if it is here it
  // is the right one; the client never derives it from an issue number itself.
  if (typeof r.comment_url === "string" && r.comment_url.startsWith(`https://github.com/${GITHUB_REPO}/`)) {
    out.push({ label: "Comment", href: r.comment_url });
  }
  if (Number.isInteger(r.pr_number)) {
    out.push({ label: `PR #${r.pr_number}`, href: r.pr_url || `https://github.com/${GITHUB_REPO}/pull/${r.pr_number}` });
  }
  if (typeof r.commit === "string" && /^[0-9a-f]{7,40}$/.test(r.commit)) {
    out.push({ label: r.commit.slice(0, 8), href: `https://github.com/${GITHUB_REPO}/commit/${r.commit}` });
  }
  if (typeof r.evidence_url === "string" && r.evidence_url.startsWith("https://")) {
    out.push({ label: "Evidence", href: r.evidence_url });
  }
  return out;
}

/** True for a fact an administrator typed in rather than one the pipeline observed. The row says so on screen. */
export const isAdministratorRecorded = (item) => item?.source === "manual_admin";

/** "Today" / "Yesterday" / "Mon 17 Nov 2026" for a Pacific calendar date string. */
export function dayHeading(day, today = todayLA()) {
  if (!day) return "";
  if (day === today) return "Today";
  const yesterday = (() => {
    const d = parseISO(`${today}T00:00:00`);
    d.setDate(d.getDate() - 1);
    return format(d, "yyyy-MM-dd");
  })();
  if (day === yesterday) return "Yesterday";
  try { return format(parseISO(`${day}T00:00:00`), "EEE d MMM yyyy"); } catch { return day; }
}

/** The clock time of one entry, in Pacific, from its timestamptz. */
export function entryTime(at) {
  if (!at) return "";
  // Postgres writes the offset as -08, -0800 or -08:00 depending on the client, and `new Date()` understands only the
  // last of those. Normalise it: miss the offset and the appended "Z" turns an afternoon in California into the next
  // morning, and a two-digit offset left alone parses as Invalid Date.
  let raw = String(at).trim().replace(" ", "T");
  if (/[+-]\d{2}$/.test(raw)) raw = `${raw}:00`;
  else if (/[+-]\d{4}$/.test(raw)) raw = `${raw.slice(0, -2)}:${raw.slice(-2)}`;
  const iso = raw.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(raw) ? raw : `${raw}Z`;
  try {
    return new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
  } catch { return ""; }
}

/**
 * The one-line daily summary. Counts only, in plain words, and it never says a deployment happened unless the gate
 * verified one: `deployments_verified` is the only deployment number the database will give us.
 */
export function summarySentence(s) {
  if (!s || !Number(s.total)) return "Nothing was recorded on this day.";
  const bits = [];
  const n = (k) => Number(s[k] || 0);
  if (n("assignments_sent")) bits.push(`${n("assignments_sent")} assignment${n("assignments_sent") === 1 ? "" : "s"} sent`);
  if (n("assessments")) bits.push(`${n("assessments")} assessment${n("assessments") === 1 ? "" : "s"}`);
  if (n("pull_requests_opened")) bits.push(`${n("pull_requests_opened")} pull request${n("pull_requests_opened") === 1 ? "" : "s"} opened`);
  if (n("merged")) bits.push(`${n("merged")} merged`);
  if (n("deployments_verified")) bits.push(`${n("deployments_verified")} deployment${n("deployments_verified") === 1 ? "" : "s"} verified`);
  if (n("followups_recorded")) bits.push(`${n("followups_recorded")} follow-up${n("followups_recorded") === 1 ? "" : "s"} recorded`);
  if (n("followups_resolved")) bits.push(`${n("followups_resolved")} follow-up${n("followups_resolved") === 1 ? "" : "s"} closed`);
  if (n("failures")) bits.push(`${n("failures")} failure${n("failures") === 1 ? "" : "s"}`);
  if (n("blocked")) bits.push(`${n("blocked")} held for a person`);
  const head = bits.length ? bits.join(", ") : `${n("total")} event${n("total") === 1 ? "" : "s"}`;
  const waiting = n("awaiting_people");
  return `${head}.${waiting ? ` ${waiting} follow-up${waiting === 1 ? "" : "s"} waiting on a person.` : ""}`;
}

// ── Follow-ups ───────────────────────────────────────────────────────────────
export const FOLLOWUP_STATUS_LABEL = {
  open: "Open",
  dispatched: "Sent to the agent",
  in_progress: "In progress",
  blocked: "Blocked",
  resolved: "Closed - verified",
  cancelled: "Cancelled",
  wont_do: "Decided not to do",
};
export const followupStatusLabel = (s) => FOLLOWUP_STATUS_LABEL[s] || s || "";
export const FOLLOWUP_OPEN_STATUSES = ["open", "dispatched", "in_progress", "blocked"];
export const isFollowupOpen = (f) => FOLLOWUP_OPEN_STATUSES.includes(f?.status);

export const PRIORITY_LABEL = { high: "High", medium: "Medium", low: "Low" };

/**
 * Whether the dashboard may offer "send to the agent". The database decides for itself as well (and refuses protected
 * work even on a direct write); this only decides whether the button is worth showing.
 */
export function canDispatchFollowup(f) {
  return !!f && f.status === "open" && !f.protected_area && (f.acceptance_criteria?.length || 0) > 0;
}

/** Why a follow-up cannot be sent automatically, in the words the dashboard shows. Null when it can. */
export function whyNotDispatchable(f) {
  if (!f) return null;
  if (f.protected_area) return `Needs a person: ${f.protected_reason || "it touches protected code"}`;
  if (f.status !== "open") return null;
  if ((f.acceptance_criteria?.length || 0) === 0) return "Needs at least one acceptance criterion before it can be sent";
  return null;
}

/** Follow-ups first by how much they need attention, then by priority - the same order the database's list uses. */
export function sortFollowups(rows) {
  const statusRank = { open: 1, blocked: 2, dispatched: 3, in_progress: 4, resolved: 8, cancelled: 9, wont_do: 9 };
  const prioRank = { high: 1, medium: 2, low: 3 };
  return [...(rows || [])].sort((a, b) =>
    (statusRank[a.status] || 5) - (statusRank[b.status] || 5) ||
    (prioRank[a.priority] || 2) - (prioRank[b.priority] || 2) ||
    String(a.created_at || "").localeCompare(String(b.created_at || "")));
}

/** The counts the follow-up panel shows in its header. */
export function followupCounts(rows) {
  const r = rows || [];
  return {
    total: r.length,
    open: r.filter((f) => f.status === "open").length,
    protected: r.filter((f) => f.protected_area && isFollowupOpen(f)).length,
    waiting: r.filter(isFollowupOpen).length,
    closed: r.filter((f) => !isFollowupOpen(f)).length,
  };
}
