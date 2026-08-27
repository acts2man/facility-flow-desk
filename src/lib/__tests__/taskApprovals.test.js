import { describe, it, expect } from "vitest";
import {
  TASK_TYPE_APPROVAL,
  APPROVAL_CATEGORIES,
  approvalCategoryLabel,
  isApprovalRequest,
  parseApprovalAmount,
  formatApprovalAmount,
  approvalFormValid,
  approvalAgeDays,
  execApprovers,
  canCloseFromAssigneeSeat,
} from "@/lib/taskApprovals";
import { canActOnApproval } from "@/lib/permissions";

// Executive Approval flow — the pure half (no React, no data layer).
//
// The impure half (claimApprovalDecision) is a conditional UPDATE against
// Supabase and is covered by the manual race test in the PR checklist, not here.

describe("APPROVAL_CATEGORIES — the six allowed categories", () => {
  it("matches the task_approval_category_check constraint exactly", () => {
    // If this list changes, the migration's CHECK must change with it or a save
    // fails at the database.
    expect(APPROVAL_CATEGORIES.map((c) => c.value)).toEqual([
      "payment_plan",
      "write_off",
      "fee_waiver",
      "refund",
      "ap_disbursement",
      "rate_exception",
    ]);
  });

  it("gives every category a friendly label", () => {
    expect(approvalCategoryLabel("payment_plan")).toBe("Payment plan");
    expect(approvalCategoryLabel("write_off")).toBe("Write-off");
    expect(approvalCategoryLabel("ap_disbursement")).toBe("AP disbursement");
    expect(approvalCategoryLabel("rate_exception")).toBe("Rate exception");
  });

  it("falls back to an em dash when there is no category", () => {
    expect(approvalCategoryLabel(null)).toBe("—");
    expect(approvalCategoryLabel("")).toBe("—");
  });
});

describe("isApprovalRequest", () => {
  it("is true ONLY for task_type = 'approval_request'", () => {
    expect(isApprovalRequest({ task_type: TASK_TYPE_APPROVAL })).toBe(true);
    expect(isApprovalRequest({ task_type: null })).toBe(false);
    expect(isApprovalRequest({ task_type: "Licensing: annual" })).toBe(false);
    expect(isApprovalRequest(null)).toBe(false);
  });
});

describe("parseApprovalAmount", () => {
  it("accepts plain numbers and numeric strings", () => {
    expect(parseApprovalAmount(1250)).toBe(1250);
    expect(parseApprovalAmount("1250.75")).toBe(1250.75);
  });

  it("tolerates typed dollar signs, commas and spaces", () => {
    expect(parseApprovalAmount("$1,250.00")).toBe(1250);
    expect(parseApprovalAmount("  2500 ")).toBe(2500);
  });

  it("REJECTS zero, negatives and non-numbers — nothing to approve", () => {
    expect(parseApprovalAmount(0)).toBeNull();
    expect(parseApprovalAmount("-40")).toBeNull();
    expect(parseApprovalAmount("abc")).toBeNull();
    expect(parseApprovalAmount("")).toBeNull();
    expect(parseApprovalAmount(null)).toBeNull();
    expect(parseApprovalAmount(undefined)).toBeNull();
  });
});

describe("formatApprovalAmount", () => {
  it("renders USD", () => {
    expect(formatApprovalAmount(1250)).toBe("$1,250.00");
    expect(formatApprovalAmount("980.5")).toBe("$980.50");
  });

  it("falls back to an em dash when there is no amount", () => {
    expect(formatApprovalAmount(null)).toBe("—");
    expect(formatApprovalAmount("nope")).toBe("—");
  });
});

describe("approvalFormValid — category AND amount are both required", () => {
  it("passes with both", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "500" })).toBe(true);
  });

  it("fails with no category", () => {
    expect(approvalFormValid({ approval_category: "", approval_amount: "500" })).toBe(false);
  });

  it("fails with no amount", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "" })).toBe(false);
  });

  it("fails with an unusable amount", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "0" })).toBe(false);
  });

  it("does NOT look at assignee or reviewer — an approval request has neither", () => {
    expect(
      approvalFormValid({
        approval_category: "write_off",
        approval_amount: "75",
        assigned_to: "",
        reviewer_id: "",
      }),
    ).toBe(true);
  });
});

describe("approvalAgeDays", () => {
  const NOW = Date.parse("2026-08-26T17:00:00Z");

  it("counts whole days since created_at", () => {
    expect(approvalAgeDays({ created_at: "2026-08-26T09:00:00Z" }, NOW)).toBe(0);
    expect(approvalAgeDays({ created_at: "2026-08-23T09:00:00Z" }, NOW)).toBe(3);
  });

  it("never goes negative on a clock skew", () => {
    expect(approvalAgeDays({ created_at: "2026-08-27T09:00:00Z" }, NOW)).toBe(0);
  });

  it("returns null when created_at is missing or unparseable", () => {
    expect(approvalAgeDays({}, NOW)).toBeNull();
    expect(approvalAgeDays({ created_at: "not a date" }, NOW)).toBeNull();
  });
});

describe("execApprovers — resolved from functional roles, never hardcoded", () => {
  const users = [
    { id: "u_ed", email: "ED@example.com" },
    { id: "u_am", email: "am@example.com" },
    { id: "u_acct", email: "acct@example.com" },
    { id: "u_care", email: "care@example.com" },
    { id: "u_norole", email: "norole@example.com" },
  ];
  const roles = {
    u_ed: "executive_director",
    u_am: "app_manager",
    u_acct: "accounting_manager",
    u_care: "caregiver",
    u_norole: null,
  };
  const roleFor = (u) => roles[u.id];

  it("keeps executive_director and app_manager only", () => {
    expect(execApprovers(users, roleFor).map((u) => u.id)).toEqual(["u_ed", "u_am"]);
  });

  it("EXCLUDES a user with no functional_assignment row", () => {
    // Deliberately the opposite of isAssignable's fail-open: approval authority
    // must be positively proven, never inherited from an unknown role.
    expect(execApprovers(users, roleFor).some((u) => u.id === "u_norole")).toBe(false);
  });

  it("normalises casing and stray whitespace on the role", () => {
    const messy = [{ id: "u_x", email: "x@example.com" }];
    expect(execApprovers(messy, () => "  Executive_Director ").map((u) => u.id)).toEqual(["u_x"]);
  });

  it("survives an empty / missing user list", () => {
    expect(execApprovers([], roleFor)).toEqual([]);
    expect(execApprovers(null, roleFor)).toEqual([]);
  });
});

describe("canActOnApproval — who sees the Approvals tab and may decide", () => {
  it("INCLUDES the exec tier", () => {
    expect(canActOnApproval("executive_director")).toBe(true);
    expect(canActOnApproval("app_manager")).toBe(true);
  });

  it("EXCLUDES everyone else, including other full-access roles", () => {
    expect(canActOnApproval("accounting_manager")).toBe(false);
    expect(canActOnApproval("compliance_manager")).toBe(false);
    expect(canActOnApproval("home_director")).toBe(false);
    expect(canActOnApproval("caregiver")).toBe(false);
    expect(canActOnApproval(null)).toBe(false);
    expect(canActOnApproval(undefined)).toBe(false);
  });
});

describe("canCloseFromAssigneeSeat — an approval request can never be self-closed", () => {
  // THE security property of this feature, and its interaction with the task
  // coverage feature. An approval request has no reviewer, and submitMutation
  // treats "no reviewer" as *assignee self-closes* -> status 'approved'. If the
  // Submit / Mark done control were ever reachable on one, whoever clicked it
  // would forge the exec approval the flow exists to record.
  //
  // Coverage (src/lib/coverage.js) lets a designated backup act on someone
  // else's queue, which puts a SECOND person in the assignee seat. These cases
  // pin that the approval rule is evaluated FIRST, so it holds for both.
  const REQUESTER = "u_requester";
  const BACKUP = "u_backup";
  const STRANGER = "u_stranger";

  const approvalRequest = {
    id: "t_appr",
    task_type: "approval_request",
    status: "pending",
    assigned_to: REQUESTER,
    reviewer_id: null,
    approval_category: "write_off",
    approval_amount: 900,
  };
  // A legacy task with no reviewer — the row shape that DOES legitimately
  // self-close, proving these cases fail for the right reason.
  const legacyNoReviewer = {
    id: "t_legacy",
    task_type: null,
    status: "pending",
    assigned_to: REQUESTER,
    reviewer_id: null,
  };
  const covering = new Set([REQUESTER]);
  const noCoverage = new Set();

  it("BLOCKS the requester from closing their own approval request", () => {
    expect(
      canCloseFromAssigneeSeat({ task: approvalRequest, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(false);
  });

  it("BLOCKS a covering user from closing an approval request — coverage must not reopen the hole", () => {
    expect(
      canCloseFromAssigneeSeat({ task: approvalRequest, userId: BACKUP, coveredIds: covering }),
    ).toBe(false);
  });

  it("BLOCKS a declined approval request too (status 'rework' is still not closable here)", () => {
    const declined = { ...approvalRequest, status: "rework", review_note: "no budget" };
    expect(
      canCloseFromAssigneeSeat({ task: declined, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(false);
    expect(
      canCloseFromAssigneeSeat({ task: declined, userId: BACKUP, coveredIds: covering }),
    ).toBe(false);
  });

  it("still ALLOWS the assignee to self-close a legacy no-reviewer task", () => {
    // Proves the block above is about task_type, not about reviewer_id being null.
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(true);
  });

  it("still ALLOWS a covering user to close an ordinary task — coverage is not broken", () => {
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: BACKUP, coveredIds: covering }),
    ).toBe(true);
  });

  it("BLOCKS someone with neither the seat nor a coverage window", () => {
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: STRANGER, coveredIds: noCoverage }),
    ).toBe(false);
  });

  it("BLOCKS a terminal task from either seat", () => {
    const done = { ...legacyNoReviewer, status: "approved" };
    expect(canCloseFromAssigneeSeat({ task: done, userId: REQUESTER, coveredIds: noCoverage })).toBe(false);
    expect(canCloseFromAssigneeSeat({ task: done, userId: BACKUP, coveredIds: covering })).toBe(false);
  });

  it("survives a missing task / missing coveredIds", () => {
    expect(canCloseFromAssigneeSeat({ task: null, userId: REQUESTER })).toBe(false);
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: REQUESTER, coveredIds: undefined }),
    ).toBe(true);
  });
});
