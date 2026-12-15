import { describe, it, expect } from "vitest";
import { sectionOf, groupQueue, holdAction, testsText, policyText, sourceText, validateAssignment, SECTIONS, HOLD_TARGETS, compactPanelProps } from "../aiDeveloperQueue.js";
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

// Every hold must state its decision concisely under its own ticket. Before
// 2026-12-01 only "questions" and "protection" did; a proposed plan or a failed
// check opened the whole thread below the entire list, so the thing just
// clicked ended up at the bottom of the page.
describe("every hold has a concise inline panel", () => {
  it("gives exactly one compact view per target, for every target", () => {
    for (const target of HOLD_TARGETS) {
      const props = compactPanelProps(target);
      const on = Object.entries(props).filter(([, value]) => value).map(([name]) => name);
      expect(on, `${target} should select exactly one compact view, got ${on.join(", ") || "none"}`).toHaveLength(1);
    }
  });

  it("covers every target holdAction can actually return", () => {
    const rows = [
      { open_question: "Which screen?" },
      { engineering_status: "needs_clarification" },
      { link: { status: "needs_info" } },
      { plan_awaiting_approval: true },
      { link: { status: "plan_proposed" } },
      { link: { tests_state: "failed" } },
      { link: { release_state: "deploy_failed" } },
      { link: { release_state: "health_failed" } },
      { link: { release_state: "blocked" } },
      { link: { status: "blocked" } },
      { link: { status: "failed" } },
      { assessment: { protected_area: true } },
      { link: { policy_state: "protected" } },
    ];
    const seen = new Set();
    for (const row of rows) {
      const action = holdAction(row);
      expect(action, JSON.stringify(row)).not.toBeNull();
      expect(HOLD_TARGETS, `holdAction returned an unknown target "${action.target}"`).toContain(action.target);
      seen.add(action.target);
      // and that target resolves to a compact view rather than the full thread
      expect(Object.values(compactPanelProps(action.target)).filter(Boolean)).toHaveLength(1);
    }
    // the four kinds of hold a person can be waiting on are all represented
    expect([...seen].sort()).toEqual(["details", "plan", "protection", "questions"]);
  });

  it("an unknown target selects no compact view, so it cannot silently render the wrong one", () => {
    expect(Object.values(compactPanelProps("something-else")).filter(Boolean)).toHaveLength(0);
    expect(Object.values(compactPanelProps(undefined)).filter(Boolean)).toHaveLength(0);
  });
});
