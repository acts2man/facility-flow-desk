import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ERROR_REVIEW_NEEDS_REVIEW,
  ERROR_REVIEW_CONFIRMED,
  ERROR_REVIEW_NOT_AN_ERROR,
  ERROR_TYPE_OPTIONS,
  errorReviewOutcome,
  errorReviewOutcomeLabel,
  errorReviewOutcomePatch,
  isErrorReviewEventDetail,
  errorTypeValue,
  errorTypeLabel,
  canEditErrorType,
  errorTypeEditPatch,
  taskAttachmentEntry,
} from "@/lib/taskErrorReview";

// Pure-logic tests for the "Possible correction" review outcome and type
// (src/lib/taskErrorReview.js). The database side — the checks, the pair, the
// error_found-only rule — is proven by supabase/tests/task_flow/
// 06_error_review_behaviour.sql via scripts/verify-task-sql.sh.

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261031153915_task_error_review_outcome_and_type.sql",
);

const report = (extra = {}) => ({
  id: "t1",
  task_type: "error_found",
  status: "pending",
  assigned_to: "reporter",
  assigned_by: "reporter",
  ...extra,
});
const NOW = "2026-10-08T17:00:00.000Z";

describe("review outcome", () => {
  it("reads NULL and unknown values as needs review", () => {
    expect(errorReviewOutcome(report())).toBe(ERROR_REVIEW_NEEDS_REVIEW);
    expect(errorReviewOutcome(report({ error_review_outcome: null }))).toBe(ERROR_REVIEW_NEEDS_REVIEW);
    expect(errorReviewOutcome(report({ error_review_outcome: "needs_review" }))).toBe(ERROR_REVIEW_NEEDS_REVIEW);
    expect(errorReviewOutcome(report({ error_review_outcome: "junk" }))).toBe(ERROR_REVIEW_NEEDS_REVIEW);
    expect(errorReviewOutcome(report({ error_review_outcome: "confirmed_error" }))).toBe(ERROR_REVIEW_CONFIRMED);
    expect(errorReviewOutcome(report({ error_review_outcome: "not_an_error" }))).toBe(ERROR_REVIEW_NOT_AN_ERROR);
  });

  it("labels the three outcomes", () => {
    expect(errorReviewOutcomeLabel(ERROR_REVIEW_NEEDS_REVIEW)).toBe("Needs review");
    expect(errorReviewOutcomeLabel(ERROR_REVIEW_CONFIRMED)).toBe("Confirmed error");
    expect(errorReviewOutcomeLabel(ERROR_REVIEW_NOT_AN_ERROR)).toBe("Not an error");
    expect(errorReviewOutcomeLabel(null)).toBe("Needs review");
  });

  it("is refused for anyone who may not close reports", () => {
    expect(() =>
      errorReviewOutcomePatch({ task: report(), outcome: ERROR_REVIEW_CONFIRMED, mayDecide: false, deciderId: "ops", nowIso: NOW }),
    ).toThrow(/Only Operations/);
  });

  it("is refused on a task that is not a possible correction", () => {
    expect(() =>
      errorReviewOutcomePatch({ task: report({ task_type: "task" }), outcome: ERROR_REVIEW_CONFIRMED, mayDecide: true, deciderId: "ops", nowIso: NOW }),
    ).toThrow();
  });

  it("refuses an unknown outcome and a missing decider", () => {
    expect(() =>
      errorReviewOutcomePatch({ task: report(), outcome: "maybe", mayDecide: true, deciderId: "ops", nowIso: NOW }),
    ).toThrow(/Unknown/);
    expect(() =>
      errorReviewOutcomePatch({ task: report(), outcome: ERROR_REVIEW_CONFIRMED, mayDecide: true, deciderId: null, nowIso: NOW }),
    ).toThrow();
  });

  it("a decision stamps who and when together, and never touches status", () => {
    const res = errorReviewOutcomePatch({ task: report(), outcome: ERROR_REVIEW_CONFIRMED, mayDecide: true, deciderId: "ops", nowIso: NOW });
    expect(res.patch).toEqual({
      error_review_outcome: "confirmed_error",
      error_review_decided_by: "ops",
      error_review_decided_at: NOW,
    });
    expect(res.patch).not.toHaveProperty("status");
    expect(res.detail).toBe("review outcome needs review → confirmed error");
  });

  it("works on a closed report too", () => {
    const res = errorReviewOutcomePatch({
      task: report({ status: "approved" }), outcome: ERROR_REVIEW_NOT_AN_ERROR, mayDecide: true, deciderId: "ops", nowIso: NOW,
    });
    expect(res.patch.error_review_outcome).toBe("not_an_error");
  });

  it("back to needs review writes NULL and clears the pair", () => {
    const decided = report({ error_review_outcome: "confirmed_error", error_review_decided_by: "ops", error_review_decided_at: NOW });
    const res = errorReviewOutcomePatch({ task: decided, outcome: ERROR_REVIEW_NEEDS_REVIEW, mayDecide: true, deciderId: "ops", nowIso: NOW });
    expect(res.patch).toEqual({ error_review_outcome: null, error_review_decided_by: null, error_review_decided_at: null });
    expect(res.detail).toBe("review outcome confirmed error → needs review");
  });

  it("returns null when nothing changes", () => {
    expect(errorReviewOutcomePatch({ task: report(), outcome: ERROR_REVIEW_NEEDS_REVIEW, mayDecide: true, deciderId: "ops", nowIso: NOW })).toBeNull();
    expect(errorReviewOutcomePatch({
      task: report({ error_review_outcome: "not_an_error" }), outcome: ERROR_REVIEW_NOT_AN_ERROR, mayDecide: true, deciderId: "ops", nowIso: NOW,
    })).toBeNull();
  });

  it("its timeline line is recognised (so it can be hidden from the reporter)", () => {
    const res = errorReviewOutcomePatch({ task: report(), outcome: ERROR_REVIEW_NOT_AN_ERROR, mayDecide: true, deciderId: "ops", nowIso: NOW });
    expect(isErrorReviewEventDetail(res.detail)).toBe(true);
    expect(isErrorReviewEventDetail("made by A → B (confirmed by Operations)")).toBe(false);
    expect(isErrorReviewEventDetail("type Wrong amount → Other")).toBe(false);
    expect(isErrorReviewEventDetail(null)).toBe(false);
  });
});

describe("type", () => {
  it("offers exactly the six approved types, in order, with the approved labels", () => {
    expect(ERROR_TYPE_OPTIONS).toEqual([
      { value: "wrong_account_or_invoice", label: "Payment posted to the wrong place" },
      { value: "payment_not_posted", label: "Payment not posted" },
      { value: "wrong_amount", label: "Wrong amount" },
      { value: "check_not_logged", label: "Check not logged in the check registry" },
      { value: "wrong_status_or_coding", label: "Wrong status or coding" },
      { value: "other", label: "Other" },
    ]);
  });

  it("matches the database check value for value", () => {
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const m = /error_type in \(([^)]*)\)/.exec(sql);
    expect(m).not.toBeNull();
    const dbValues = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(dbValues).toEqual(ERROR_TYPE_OPTIONS.map((o) => o.value));
  });

  it("stores NULL for blank or unknown picks", () => {
    expect(errorTypeValue("")).toBeNull();
    expect(errorTypeValue(undefined)).toBeNull();
    expect(errorTypeValue("typo")).toBeNull();
    expect(errorTypeValue("toString")).toBeNull();
    expect(errorTypeValue("wrong_amount")).toBe("wrong_amount");
    expect(errorTypeLabel("check_not_logged")).toBe("Check not logged in the check registry");
    expect(errorTypeLabel(null)).toBeNull();
  });

  it("the reporter may change it while open; Operations always", () => {
    expect(canEditErrorType({ task: report(), mayClose: false, userId: "reporter" })).toBe(true);
    expect(canEditErrorType({ task: report({ status: "approved" }), mayClose: false, userId: "reporter" })).toBe(false);
    expect(canEditErrorType({ task: report({ status: "cancelled" }), mayClose: false, userId: "reporter" })).toBe(false);
    expect(canEditErrorType({ task: report(), mayClose: false, userId: "someone-else" })).toBe(false);
    expect(canEditErrorType({ task: report({ status: "approved" }), mayClose: true, userId: "ops" })).toBe(true);
    expect(canEditErrorType({ task: report({ task_type: "task" }), mayClose: true, userId: "ops" })).toBe(false);
  });

  it("edit patch: null when unchanged, refused when not allowed, else a patch + timeline line", () => {
    expect(errorTypeEditPatch({ task: report({ error_type: "other" }), errorType: "other", mayEdit: false })).toBeNull();
    expect(errorTypeEditPatch({ task: report(), errorType: "", mayEdit: false })).toBeNull();
    expect(() => errorTypeEditPatch({ task: report(), errorType: "other", mayEdit: false })).toThrow();
    expect(errorTypeEditPatch({ task: report(), errorType: "wrong_amount", mayEdit: true })).toEqual({
      patch: { error_type: "wrong_amount" },
      detail: "type not set → Wrong amount",
    });
    expect(errorTypeEditPatch({ task: report({ error_type: "wrong_amount" }), errorType: "", mayEdit: true })).toEqual({
      patch: { error_type: null },
      detail: "type Wrong amount → not set",
    });
    expect(errorTypeEditPatch({ task: report({ task_type: "task" }), errorType: "other", mayEdit: true })).toBeNull();
  });
});

describe("attachments from the create form", () => {
  it("are stored in the same shape the card Attach button writes", () => {
    const entry = taskAttachmentEntry(
      { success: true, filename: "screenshot-1.png", file_url: "https://x/care-home-files/f/1-screenshot-1.png" },
      { uploadedBy: "a@b.c", nowIso: NOW },
    );
    expect(entry).toEqual({
      name: "screenshot-1.png",
      url: "https://x/care-home-files/f/1-screenshot-1.png",
      uploaded_at: NOW,
      uploaded_by: "a@b.c",
    });
    expect(Object.keys(entry).sort()).toEqual(["name", "uploaded_at", "uploaded_by", "url"]);
  });
});

describe("Tasks page wiring (source guards)", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../pages/Tasks.jsx"), "utf8");

  it("hides review-outcome timeline lines from anyone who cannot close reports", () => {
    expect(src).toMatch(/if \(!mayCloseErrors && e\.event === "edited" && isErrorReviewEventDetail\(e\.detail\)\) continue;/);
  });

  it("renders the review panel in the detail dialog only for closers, once the columns exist", () => {
    // Open report: the decisions show even before the Part A columns exist (the
    // database functions are what decide); closed report: the Part A panel.
    expect(src).toMatch(/errorReport && mayCloseErrors && \(errorReviewReady \|\| task\.status === "pending"\) && \(\s*<ErrorReviewControls/);
  });

  it("shows the outcome on the detail facts only for closers, once the columns exist", () => {
    expect(src).toMatch(/<ErrorFacts\s+task=\{task\}\s+nameFor=\{nameFor\}\s+showOutcome=\{mayCloseErrors && errorReviewReady\}/);
  });

  // The frontend (and every deploy preview) can run before the migration that
  // adds the columns (CLAUDE.md §11). PostgREST refuses a write that names an
  // unknown column ("Could not find the 'error_type' column ... in the schema
  // cache"), which broke every new report on the PR 892 preview.
  describe("tolerates the columns not existing yet", () => {
    it("probes all four new columns", () => {
      expect(src).toMatch(
        /\.select\("error_type, error_review_outcome, error_review_decided_by, error_review_decided_at"\)/,
      );
    });

    it("the create path writes error_type only once the probe succeeded", () => {
      expect(src).toContain("...(errorReviewReady ? { error_type: errorTypeValue(form.error_type) } : {}),");
      expect(src).not.toMatch(/^\s*error_type: errorTypeValue\(form\.error_type\),/m);
    });

    it("the edit path diffs the type only once the probe succeeded", () => {
      expect(src).toContain("const type = errorReviewReady && errorTypeEditPatch({");
    });

    it("the outcome and type mutations refuse before the columns exist", () => {
      expect(src).toMatch(/mutationFn: async \(\{ task, outcome \}\) => \{\s*if \(!errorReviewReady\) throw/);
      expect(src).toMatch(/mutationFn: async \(\{ task, errorType \}\) => \{\s*if \(!errorReviewReady\) throw/);
    });

    it("the Type dropdown and the Errors-tab review panel are hidden until then", () => {
      expect(src).toMatch(/\{showErrorType && \(\s*<div>\s*<Label>Type/);
      // The decisions are always there on an open report; only the Type picker
      // waits for the columns.
      expect(src).toContain("onSetErrorType={reviewReady ? onSetErrorType : undefined}");
    });
  });
});
