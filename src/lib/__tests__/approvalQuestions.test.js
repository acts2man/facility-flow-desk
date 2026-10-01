import { describe, it, expect } from "vitest";
import {
  isQuestionPending,
  approvalQuestionRecipients,
  questionAskersAnsweredBy,
} from "../approvalQuestions";

const approval = (over = {}) => ({
  id: "t1",
  task_type: "approval_request",
  status: "pending",
  assigned_to: "req",
  assigned_by: "req",
  question_pending_since: null,
  ...over,
});

describe("isQuestionPending", () => {
  it("is true only for an open approval request with a pending question", () => {
    expect(isQuestionPending(approval({ question_pending_since: "2026-10-01T17:00:00Z" }))).toBe(true);
    expect(isQuestionPending(approval())).toBe(false);
  });
  it("is false once the request is decided", () => {
    const at = "2026-10-01T17:00:00Z";
    expect(isQuestionPending(approval({ status: "approved", question_pending_since: at }))).toBe(false);
    expect(isQuestionPending(approval({ status: "rework", question_pending_since: at }))).toBe(false);
  });
  it("is false for an ordinary task", () => {
    expect(isQuestionPending({ task_type: "task", status: "pending", question_pending_since: "x" })).toBe(false);
    expect(isQuestionPending(null)).toBe(false);
  });
});

describe("approvalQuestionRecipients", () => {
  it("dedupes requester and assignee", () => {
    expect(approvalQuestionRecipients(approval(), "exec")).toEqual(["req"]);
  });
  it("includes both when they differ, never the asker", () => {
    expect(approvalQuestionRecipients(approval({ assigned_to: "a", assigned_by: "b" }), "exec")).toEqual(["b", "a"]);
    expect(approvalQuestionRecipients(approval({ assigned_to: "a", assigned_by: "b" }), "a")).toEqual(["b"]);
  });
});

describe("questionAskersAnsweredBy", () => {
  const c = (id, kind, author_id, created_at) => ({ id, kind, author_id, created_at });
  it("returns everyone who asked since the previous reply", () => {
    const rows = [
      c("q0", "question", "old", "2026-10-01T10:00:00Z"),
      c("r0", "reply", "req", "2026-10-01T11:00:00Z"),
      c("q1", "question", "nina", "2026-10-01T12:00:00Z"),
      c("x", "comment", "mark", "2026-10-01T12:30:00Z"),
      c("q2", "question", "mark", "2026-10-01T13:00:00Z"),
      c("q3", "question", "nina", "2026-10-01T13:30:00Z"),
      c("r1", "reply", "req", "2026-10-01T14:00:00Z"),
    ];
    expect(questionAskersAnsweredBy(rows, rows[6])).toEqual(["nina", "mark"]);
  });
  it("ignores questions posted after the reply and the replier themselves", () => {
    const rows = [
      c("q1", "question", "req", "2026-10-01T12:00:00Z"),
      c("r1", "reply", "req", "2026-10-01T13:00:00Z"),
      c("q2", "question", "nina", "2026-10-01T14:00:00Z"),
    ];
    expect(questionAskersAnsweredBy(rows, rows[1])).toEqual([]);
  });
  it("handles a missing reply", () => {
    expect(questionAskersAnsweredBy([], null)).toEqual([]);
  });
});
