import { describe, expect, it } from "vitest";
import { activeTicketRows, PIPELINE_STEPS, ticketCompletion, ticketNextStep, ticketProgress } from "../aiDeveloperTicketProgress";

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

describe("ticket completion estimate", () => {
  const start = Date.parse(base.link.last_event_at);
  const estimate = (row, elapsed = 0) => ticketCompletion(row, ticketProgress(row), start + elapsed);

  it("advances during investigation and stops short of the next milestone", () => {
    const row = { ...base, link: { ...base.link, status: "investigating" } };
    expect(estimate(row)).toEqual({ percent: 15, moving: true });
    expect(estimate(row, 90_000)).toEqual({ percent: 27, moving: true });
    expect(estimate(row, 600_000)).toEqual({ percent: 39, moving: false });
  });

  it("holds a completed assessment while it waits for implementation or review", () => {
    const row = { ...base, link: { ...base.link, status: "assessed" },
      assessment: { classification: "missing_feature", recommendation: "code_change" } };
    expect(estimate(row, 300_000)).toEqual({ percent: 40, moving: false });
    expect(estimate({ ...row, protected_review: true }, 300_000)).toEqual({ percent: 40, moving: false });
  });

  it("holds on failed checks and caps a merged PR below 100 until deployment is verified", () => {
    const row = { ...base, link: { ...base.link, kind: "implement", status: "pr_ready", pr_number: 1142,
      tests_state: "failed" } };
    expect(estimate(row, 300_000)).toEqual({ percent: 75, moving: false });
    const merged = { ...row, link: { ...row.link, tests_state: "passed", pr_merged: true } };
    expect(estimate(merged, 300_000)).toEqual({ percent: 99, moving: false });
    expect(estimate({ ...merged, link: { ...merged.link, release_state: "deployed" } }))
      .toEqual({ percent: 100, moving: false });
  });

  it("shows manually resolved tickets as complete even with an old engineering hold", () => {
    const row = { ...base, ticket_status: "resolved", protected_review: true };
    expect(ticketProgress(row)).toMatchObject({ complete: true, label: "Ticket resolved", blocked: false });
    expect(estimate(row)).toEqual({ percent: 100, moving: false });
    expect(activeTicketRows([row])).toEqual([row]);
  });
});

describe("help-ticket recovery actions", () => {
  const next = (row, at) => ticketNextStep(row, ticketProgress(row), Date.parse(base.link.last_event_at) + at);

  it("offers retry only after an unacknowledged assessment goes quiet", () => {
    expect(next(base, 899_999).target).toBe("details");
    expect(next(base, 900_000).target).toBe("retry");
    expect(next({ ...base, link: { ...base.link, status: "accepted" } }, 900_000).target).toBe("details");
  });

  it("routes training, questions and proposed plans to distinct actions", () => {
    const assessed = { ...base, link: { ...base.link, status: "assessed" },
      assessment: { classification: "training_request", recommendation: "training_reply" } };
    expect(next(assessed, 900_000).target).toBe("reporter");
    expect(next({ ...assessed, assessment: { ...assessed.assessment, questions: ["Which screen?"] } }, 900_000))
      .toMatchObject({ target: "questions", reason: "Which screen?", tab: "holds" });
    expect(next({ ...assessed, link: { ...base.link, status: "plan_proposed" } }, 900_000))
      .toMatchObject({ target: "plan", tab: "holds" });
  });

  it("keeps a retired assessment visible while waiting for the dispatcher", () => {
    const retired = { ...base, link: { ...base.link, status: "closed" } };
    expect(activeTicketRows([retired])).toEqual([retired]);
    expect(next(retired, 900_000).label).toBe("Check assessment dispatch");
  });
});

it("keeps a historical protection flag from blocking a training reply or disguising a question", () => {
  const row = { ...base, protected_review: true, link: { ...base.link, status: "assessed" },
    assessment: { classification: "training_request", recommendation: "training_reply", protected_area: true } };
  expect(ticketNextStep(row, ticketProgress(row), Date.now()).target).toBe("reporter");
  const question = { ...row, assessment: { ...row.assessment, questions: ["Which screen?"] } };
  expect(ticketProgress(question).label).toBe("Waiting for clarification");
  expect(ticketNextStep(question, ticketProgress(question), Date.now()).target).toBe("questions");
});

it("excludes held tickets from the active list, including questions recorded only in Engineering Queue", () => {
  const held = { ...base, id: "held", protected_review: true, assessment: { classification: "missing_feature" },
    link: { ...base.link, status: "assessed" } };
  const question = { ...base, id: "question" };
  const plan = { ...base, id: "plan", plan_awaiting_approval: true };
  expect(activeTicketRows([held, question, plan, base], [{ id: question.id, open_question: "Which screen?" }])
    .map(row => row.id)).toEqual([base.id]);
});
