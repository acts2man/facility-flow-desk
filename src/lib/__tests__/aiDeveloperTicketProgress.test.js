import { describe, expect, it } from "vitest";
import { activeTicketRows, PIPELINE_STEPS, ticketProgress } from "../aiDeveloperTicketProgress";

const base = {
  id: "thread-1", ticket_id: "ticket-1", ticket_number: "TKT-01062",
  title: "Add edit button to discharge",
  link: { kind: "assess", status: "sent", issue_number: 1132, last_event_at: "2026-11-24T20:11:00Z" },
};

describe("live help ticket progress", () => {
  it("displays a sent ticket as one recorded milestone, never percent done", () => {
    expect(PIPELINE_STEPS).toHaveLength(5);
    expect(ticketProgress(base)).toMatchObject({ reached: 1, total: 5, label: "Sent — waiting for Claude Code" });
  });
  it("recognizes actual investigation, but does not infer an assessment result", () => {
    expect(ticketProgress({ ...base, link: { ...base.link, status: "investigating" } }))
      .toMatchObject({ reached: 2, label: "Claude Code investigating", hasPr: false });
  });
  it("only treats an assessment as returned when a structured assessment is recorded", () => {
    const row = { ...base, link: { ...base.link, status: "assessed" },
      assessment: { classification: "missing_feature", recommendation: "code_change" } };
    expect(ticketProgress(row)).toMatchObject({ reached: 3, finishedAssessmentOnly: true, hasPr: false });
  });
  it("does not misrepresent a draft PR as a deployed fix", () => {
    const row = { ...base, link: { kind: "implement", status: "pr_ready", issue_number: 1141,
      pr_number: 1142, pr_url: "https://github.com/acts2man/facility-flow-desk/pull/1142", tests_state: "passed" } };
    expect(ticketProgress(row)).toMatchObject({ reached: 5, hasPr: true, testLabel: "Tests passed" });
    expect(ticketProgress(row).label).toMatch(/Draft PR opened/);
  });
  it("shows protected, blocked and unanswered tickets without implying completed fixes", () => {
    const row = { ...base, protected_review: true, open_question: "Which screen?", link: { ...base.link, status: "needs_info" } };
    expect(ticketProgress(row)).toMatchObject({ blocked: true, hasPr: false });
  });
  it("only displays actual help-ticket links, sorted by latest event", () => {
    const other = { ...base, id: "thread-2", ticket_id: "ticket-2",
      link: { ...base.link, status: "investigating", last_event_at: "2026-11-24T20:14:00Z" } };
    const direct = { ...base, id: "direct", ticket_id: null };
    expect(activeTicketRows([base, direct, other]).map(r => r.id)).toEqual(["thread-2", "thread-1"]);
  });
});
