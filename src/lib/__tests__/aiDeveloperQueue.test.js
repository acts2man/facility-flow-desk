import { describe, it, expect } from "vitest";
import { sectionOf, groupQueue, holdAction, testsText, policyText, sourceText, validateAssignment, SECTIONS } from "../aiDeveloperQueue.js";
import { STATUS_TEXT } from "../aiDeveloperGithub.js";

const row = (o = {}) => ({ id: "t", title: "x", source: "ticket", engineering_status: "discussing", unsent: false, plan_awaiting_approval: false, open_question: null, latest_finding: null, link: null, ...o });

describe("queue sections (decided only from recorded facts)", () => {
  it("puts what needs the administrator first", () => {
    expect(sectionOf(row({ open_question: "Which screen?", plan_awaiting_approval: true, unsent: true }))).toBe("needs_answer");
    expect(sectionOf(row({ plan_awaiting_approval: true, unsent: true }))).toBe("plan_approval");
    expect(sectionOf(row({ unsent: true }))).toBe("new");
    expect(sectionOf(row({ link: { status: "needs_info" } }))).toBe("needs_answer");
    expect(sectionOf(row({ engineering_status: "needs_clarification" }))).toBe("needs_answer");
  });
  it("running work, then results", () => {
    for (const s of ["sent", "accepted", "investigating", "in_progress"]) expect(sectionOf(row({ link: { status: s } }))).toBe("active");
    expect(sectionOf(row({ link: { status: "pr_ready", pr_url: "https://github.com/acts2man/facility-flow-desk/pull/9" } }))).toBe("results");
    expect(sectionOf(row({ link: { status: "plan_proposed" } }))).toBe("results");
    expect(sectionOf(row({ latest_finding: "found it", link: { status: "investigating" } }))).toBe("active");
  });
  it("groups both sources into the same sections and tolerates bad input", () => {
    const g = groupQueue([row({ id: "a", source: "direct", unsent: true }), row({ id: "b", source: "ticket", unsent: true }), null && 1].filter(Boolean));
    expect(g.new.map((r) => r.id)).toEqual(["a", "b"]);
    expect(Object.keys(groupQueue(undefined))).toEqual(SECTIONS.map((s) => s.key));
  });
});

describe("wording never invents a result", () => {
  it("tests and policy come only from what GitHub Actions reported", () => {
    expect(testsText(null)).toBeNull(); expect(testsText({ pr_number: null })).toBeNull();
    expect(testsText({ pr_number: 3, tests_state: "none" })).toBe("Tests not reported yet");
    expect(testsText({ pr_number: 3, tests_state: "passed" })).toBe("Tests passed");
    expect(testsText({ pr_number: 3, tests_state: "failed" })).toBe("Tests FAILED");
    expect(policyText({ policy_state: "none" })).toBeNull(); expect(policyText({ policy_state: "protected" })).toMatch(/human review/);
  });
  it("labels the source and every link status is worded", () => {
    expect(sourceText({ source: "direct" })).toBe("Direct assignment"); expect(sourceText({ source: "ticket", ticket_number: "TKT-1" })).toBe("Support ticket TKT-1");
    for (const s of ["reserved", "sent", "accepted", "investigating", "needs_info", "plan_proposed", "in_progress", "pr_ready", "closed"]) expect(STATUS_TEXT[s]).toBeTruthy();
  });
  it("validates a new assignment", () => {
    expect(validateAssignment({ title: "ab", request: "long enough text here" })).toMatch(/title/);
    expect(validateAssignment({ title: "A title", request: "short" })).toMatch(/Describe/);
    expect(validateAssignment({ title: "A title", request: "x".repeat(4001) })).toMatch(/4000/);
    expect(validateAssignment({ title: "A title", request: "A request that is long enough." })).toBeNull();
  });
});

describe("active hold reasons", () => {
  const assessment = { classification: "missing_feature", recommendation: "code_change" };
  const protectedRow = { protected_review: true, assessment, link: { kind: "assess", status: "assessed" } };

  it("prioritizes the recorded clarification over a historical protection flag", () => {
    expect(holdAction({ ...protectedRow, engineering_status: "needs_clarification",
      assessment: { ...assessment, questions: ["Which screen needs the change?"] } }))
      .toMatchObject({ target: "questions", reason: "Which screen needs the change?" });
  });

  it("preserves genuine protection decisions and identifies other blockers correctly", () => {
    expect(holdAction(protectedRow)?.target).toBe("protection");
    expect(holdAction({ ...protectedRow, link: { ...protectedRow.link, tests_state: "failed" } })?.target).toBe("details");
    expect(holdAction({ link: { release_state: "blocked" } })?.label).toBe("Review release blocker");
  });
});
