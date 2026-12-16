import { describe, it, expect } from "vitest";
import {
  TASK_TYPE_TASK,
  TASK_TYPE_APPROVAL,
  TASK_TYPE_ERROR_FOUND,
  TASK_TYPE_OPTIONS,
  isErrorFound,
  taskTypeBucket,
  taskTypeLabel,
} from "@/lib/taskTypes";
import {
  OPERATIONS_ROLE,
  OPERATIONS_FALLBACK_ROLE,
  ERROR_FOUND_CLOSER_ROLES,
  canCloseErrorFound,
  operationsRecipients,
  errorFoundRecipients,
  errorFoundMonth,
  errorFoundByMonth,
  monthLabel,
  claimErrorFoundClose,
  rolesForFromAssignments,
  operationsRoutingHealth,
  operationsRoutingMessage,
} from "@/lib/taskErrorFound";
import {
  TASK_TYPE_APPROVAL as REEXPORTED_APPROVAL,
  canCloseFromAssigneeSeat,
  selfClosesOnSubmit,
} from "@/lib/taskApprovals";
import { statusLabelFor } from "@/lib/taskDisplay";

// Error Found flow + self-approval collapse — the pure half. The database
// half (trigger + backfill + view) is proven by supabase/tests/task_flow via
// scripts/verify-task-sql.sh, which needs a local PostgreSQL and is not part
// of `npm test`.

describe("task type vocabulary", () => {
  it("offers exactly four manual types, in the required order (Maintenance last)", () => {
    expect(TASK_TYPE_OPTIONS.map((o) => o.value)).toEqual([
      TASK_TYPE_TASK,
      TASK_TYPE_APPROVAL,
      TASK_TYPE_ERROR_FOUND,
      "maintenance_request",
    ]);
    expect(TASK_TYPE_OPTIONS.map((o) => o.label)).toEqual([
      "Task",
      "Approval request",
      "Possible correction",
      "Maintenance",
    ]);
  });

  it("keeps the approval constant identical through the taskApprovals re-export", () => {
    expect(REEXPORTED_APPROVAL).toBe(TASK_TYPE_APPROVAL);
    expect(TASK_TYPE_APPROVAL).toBe("approval_request");
    expect(TASK_TYPE_ERROR_FOUND).toBe("error_found");
  });

  it("buckets approval and error_found as themselves, everything else as task", () => {
    expect(taskTypeBucket({ task_type: "approval_request" })).toBe("approval_request");
    expect(taskTypeBucket({ task_type: "error_found" })).toBe("error_found");
    expect(taskTypeBucket({ task_type: "task" })).toBe("task");
    // A detector's alert_type rides in task_type on auto tasks — still a task.
    expect(taskTypeBucket({ task_type: "billing_delivery" })).toBe("task");
    // Rows older than the backfill (and the one ACH rollup row it skips).
    expect(taskTypeBucket({ task_type: null })).toBe("task");
    expect(taskTypeBucket({})).toBe("task");
    expect(taskTypeBucket(null)).toBe("task");
  });

  it("labels by bucket", () => {
    expect(taskTypeLabel({ task_type: "error_found" })).toBe("Possible correction");
    expect(taskTypeLabel({ task_type: "ach_enrollment_gap" })).toBe("Task");
  });

  it("isErrorFound matches only the error_found type", () => {
    expect(isErrorFound({ task_type: "error_found" })).toBe(true);
    expect(isErrorFound({ task_type: "approval_request" })).toBe(false);
    expect(isErrorFound({ task_type: null })).toBe(false);
    expect(isErrorFound(undefined)).toBe(false);
  });
});

describe("Error Found status wording", () => {
  it("reads Open / Closed rather than the reviewer vocabulary", () => {
    expect(statusLabelFor({ task_type: "error_found", status: "pending" })).toBe("Open");
    expect(statusLabelFor({ task_type: "error_found", status: "approved" })).toBe("Closed");
    expect(statusLabelFor({ task_type: "error_found", status: "cancelled" })).toBe("Cancelled");
  });
  it("leaves ordinary tasks and approvals untouched", () => {
    expect(statusLabelFor({ task_type: "task", status: "approved" })).toBe("Done");
    expect(statusLabelFor({ task_type: "approval_request", status: "pending" })).toBe("Awaiting approval");
  });
});

describe("Error Found cannot close from the assignee seat", () => {
  const me = "u-reporter";
  const report = { task_type: "error_found", status: "pending", assigned_to: me, reviewer_id: null };

  it("refuses the reporter, even though they are the assignee on a pending row", () => {
    expect(canCloseFromAssigneeSeat({ task: report, userId: me, coveredIds: new Set() })).toBe(false);
  });
  it("refuses a backup covering the reporter too", () => {
    expect(
      canCloseFromAssigneeSeat({ task: report, userId: "u-backup", coveredIds: new Set([me]) }),
    ).toBe(false);
  });
  it("still allows an ordinary reviewer-less legacy task (the branch it must not revive)", () => {
    const legacy = { task_type: "task", status: "pending", assigned_to: me, reviewer_id: null };
    expect(canCloseFromAssigneeSeat({ task: legacy, userId: me, coveredIds: new Set() })).toBe(true);
  });
  it("a null reviewer is never a self-close, so the collapse cannot fire on a report", () => {
    expect(selfClosesOnSubmit(report)).toBe(false);
  });
});

describe("self-approval collapse (selfClosesOnSubmit)", () => {
  it("is true only when the reviewer IS the assignee", () => {
    expect(selfClosesOnSubmit({ assigned_to: "a", reviewer_id: "a" })).toBe(true);
    expect(selfClosesOnSubmit({ assigned_to: "a", reviewer_id: "b" })).toBe(false);
  });
  it("ignores the creator — a self-created task with an outside reviewer keeps its review", () => {
    expect(selfClosesOnSubmit({ assigned_by: "a", assigned_to: "a", reviewer_id: "b" })).toBe(false);
    expect(selfClosesOnSubmit({ assigned_by: "b", assigned_to: "a", reviewer_id: "a" })).toBe(true);
  });
  it("is false with no reviewer, no assignee, or no task", () => {
    expect(selfClosesOnSubmit({ assigned_to: "a", reviewer_id: null })).toBe(false);
    expect(selfClosesOnSubmit({ assigned_to: null, reviewer_id: "a" })).toBe(false);
    expect(selfClosesOnSubmit(null)).toBe(false);
  });
});

describe("routing", () => {
  const nina = { id: "u-nina", email: "nina@example.com" };
  const mark = { id: "u-mark", email: "mark@example.com" };
  const javier = { id: "u-javier", email: "javier@example.com" };
  const troy = { id: "u-troy", email: "troy@example.com" };
  const clerk = { id: "u-clerk", email: "clerk@example.com" };
  const users = [nina, mark, javier, troy, clerk];

  // Nina keeps executive_director as her PRIMARY role and holds the operations
  // token as an ADDITIONAL role — exactly how the Admin Users page stores it.
  const rolesFor = (u) =>
    ({
      "u-nina": ["executive_director", "operations"],
      "u-mark": ["executive_director"],
      "u-javier": ["executive_director"],
      "u-troy": ["app_manager"],
      "u-clerk": ["accounting_manager"],
    })[u.id] || [];

  it("the routing token is the exact string 'operations' and the fallback is app_manager", () => {
    expect(OPERATIONS_ROLE).toBe("operations");
    expect(OPERATIONS_FALLBACK_ROLE).toBe("app_manager");
  });

  it("resolves the Operations seat from the token, wherever it is held", () => {
    expect(operationsRecipients(users, rolesFor)).toEqual([nina]);
    // Primary-role holder works too.
    expect(operationsRecipients([{ id: "x" }], () => "OPERATIONS")).toHaveLength(1);
    expect(operationsRecipients([{ id: "x" }], () => ["Operations "])).toHaveLength(1);
  });

  it("routes to Operations only — never to the other executives", () => {
    const r = errorFoundRecipients({ users, rolesFor, requesterId: clerk.id });
    expect(r.recipients).toEqual([nina]);
    expect(r.fallback).toBe(false);
    expect(r.reason).toBeNull();
    expect(r.recipients).not.toContain(mark);
    expect(r.recipients).not.toContain(javier);
  });

  it("falls back to the platform owner ONLY when nobody holds the token, and says so", () => {
    const noOps = (u) => (u.id === "u-nina" ? ["executive_director"] : rolesFor(u));
    const r = errorFoundRecipients({ users, rolesFor: noOps, requesterId: clerk.id });
    expect(r.recipients).toEqual([troy]);
    expect(r.fallback).toBe(true);
    expect(r.reason).toBe("unassigned");
    expect(r.recipients).not.toContain(mark);
    expect(r.recipients).not.toContain(javier);
  });

  it("falls back when the reporter is the only Operations holder", () => {
    const r = errorFoundRecipients({ users, rolesFor, requesterId: nina.id });
    expect(r.recipients).toEqual([troy]);
    expect(r.fallback).toBe(true);
    expect(r.reason).toBe("requester");
  });

  it("can end with nobody when the owner is also the reporter, and reports that honestly", () => {
    const noOps = (u) => (u.id === "u-nina" ? ["executive_director"] : rolesFor(u));
    const r = errorFoundRecipients({ users, rolesFor: noOps, requesterId: troy.id });
    expect(r.recipients).toEqual([]);
    expect(r.fallback).toBe(true);
  });

  it("only the Operations seat and the platform owner may close a report", () => {
    expect(ERROR_FOUND_CLOSER_ROLES).toEqual(["operations", "app_manager"]);
    expect(canCloseErrorFound("executive_director", ["operations"])).toBe(true);
    expect(canCloseErrorFound("operations")).toBe(true);
    expect(canCloseErrorFound("app_manager")).toBe(true);
    expect(canCloseErrorFound("executive_director")).toBe(false);
    expect(canCloseErrorFound("executive_director", [])).toBe(false);
    expect(canCloseErrorFound("office_manager")).toBe(false);
    expect(canCloseErrorFound(null)).toBe(false);
  });
});

describe("routing health (exactly one holder is healthy)", () => {
  const nina = { id: "u-nina", email: "Nina@Example.com", first_name: "Nina", last_name: "J" };
  const mark = { id: "u-mark", email: "mark@example.com" };
  const troy = { id: "u-troy", email: "troy@example.com" };
  const assignments = [
    { user_email: "ninaj@example.com", assigned_role: "executive_director", additional_roles: [] },
    { user_email: "nina@example.com", assigned_role: "executive_director", additional_roles: ["operations"] },
    { user_email: "MARK@example.com", assigned_role: "executive_director", additional_roles: null },
    { user_email: "troy@example.com", assigned_role: "app_manager", additional_roles: [] },
  ];

  it("resolves primary + additional roles from functional_assignment rows, case-insensitively", () => {
    const rolesFor = rolesForFromAssignments(assignments);
    expect(rolesFor(nina)).toEqual(["executive_director", "operations"]);
    expect(rolesFor(mark)).toEqual(["executive_director"]);
    expect(rolesFor({ email: "nobody@example.com" })).toEqual([]);
    expect(rolesFor(null)).toEqual([]);
  });

  it("is ok with one holder", () => {
    const h = operationsRoutingHealth([nina, mark, troy], rolesForFromAssignments(assignments));
    expect(h.status).toBe("ok");
    expect(h.holders).toEqual([nina]);
    expect(operationsRoutingMessage(h)).toBeNull();
  });

  it("is unassigned with none, and the message names the fix", () => {
    const h = operationsRoutingHealth([mark, troy], rolesForFromAssignments(assignments));
    expect(h.status).toBe("unassigned");
    expect(operationsRoutingMessage(h)).toMatch(/No active user holds the "operations" role/);
    expect(operationsRoutingMessage(h)).toMatch(/Admin Users/);
  });

  it("is multiple with two, names both, and every holder is still alerted", () => {
    const two = [
      ...assignments,
      { user_email: "mark@example.com", assigned_role: "executive_director", additional_roles: ["operations"] },
    ];
    const rolesFor = rolesForFromAssignments(two);
    const h = operationsRoutingHealth([nina, mark, troy], rolesFor);
    expect(h.status).toBe("multiple");
    expect(h.holders).toEqual([nina, mark]);
    expect(operationsRoutingMessage(h, (u) => u.id)).toMatch(/2 users hold .* \(u-nina, u-mark\)/);
    const r = errorFoundRecipients({ users: [nina, mark, troy], rolesFor, requesterId: troy.id });
    expect(r.recipients).toEqual([nina, mark]);
    expect(r.multiple).toBe(true);
    expect(r.fallback).toBe(false);
  });

  it("a deactivated holder does not count (callers pass ACTIVE users only)", () => {
    const h = operationsRoutingHealth([mark, troy], rolesForFromAssignments(assignments));
    expect(h.status).toBe("unassigned");
  });
});

describe("monthly reporting", () => {
  it("buckets by the Pacific month, not the UTC one", () => {
    // 2026-09-01T03:30Z is still Aug 31 in Los Angeles.
    expect(errorFoundMonth({ created_at: "2026-09-01T03:30:00Z" })).toBe("2026-08");
    expect(errorFoundMonth({ created_at: "2026-09-01T12:00:00Z" })).toBe("2026-09");
    expect(errorFoundMonth({ created_at: "garbage" })).toBeNull();
    expect(errorFoundMonth({})).toBeNull();
  });

  it("counts the outcome buckets per month, newest first, skipping cancelled and non-error rows", () => {
    const rows = errorFoundByMonth([
      { id: "r1", task_type: "error_found", status: "pending",   created_at: "2026-09-02T18:00:00Z" },
      { id: "r2", task_type: "error_found", status: "approved",  error_review_outcome: "confirmed_error", error_correction_task_id: "c2", created_at: "2026-09-05T18:00:00Z" },
      { id: "c2", task_type: "task",        status: "approved",  created_at: "2026-09-05T19:00:00Z" },
      { id: "r3", task_type: "error_found", status: "cancelled", error_review_outcome: "confirmed_error", created_at: "2026-09-06T18:00:00Z" },
      { id: "r4", task_type: "error_found", status: "approved",  error_review_outcome: "confirmed_error", created_at: "2026-08-20T18:00:00Z" },
      { id: "t1", task_type: "task",        status: "approved",  created_at: "2026-09-07T18:00:00Z" },
      { id: "a1", task_type: "approval_request", status: "pending", created_at: "2026-09-07T18:00:00Z" },
    ]);
    expect(rows).toEqual([
      { month: "2026-09", reported: 2, confirmed: 1, fixed: 1, inProgress: 0, beforeTracking: 0, notAnError: 0, needsReview: 1 },
      { month: "2026-08", reported: 1, confirmed: 1, fixed: 0, inProgress: 0, beforeTracking: 1, notAnError: 0, needsReview: 0 },
    ]);
  });

  it("labels a month", () => {
    expect(monthLabel("2026-09")).toBe("Sep 2026");
    expect(monthLabel("nope")).toBe("nope");
  });
});

describe("claimErrorFoundClose", () => {
  function fakeSupabase(rows) {
    const calls = { eq: [] };
    const chain = {
      update: (patch) => { calls.patch = patch; return chain; },
      eq: (col, val) => { calls.eq.push([col, val]); return chain; },
      select: async () => ({ data: rows, error: null }),
    };
    return { from: (t) => { calls.table = t; return chain; }, calls };
  }

  it("is a compare-and-set on pending + error_found and reports the claim", async () => {
    const sb = fakeSupabase([{ id: "t1", status: "approved" }]);
    const r = await claimErrorFoundClose(sb, { taskId: "t1", patch: { status: "approved", error_closed_by: "u-nina" } });
    expect(r.claimed).toBe(true);
    expect(sb.calls.table).toBe("task");
    expect(sb.calls.eq).toEqual([["id", "t1"], ["status", "pending"], ["task_type", "error_found"]]);
  });

  it("reports claimed:false when another closer got there first", async () => {
    const sb = fakeSupabase([]);
    const r = await claimErrorFoundClose(sb, { taskId: "t1", patch: { status: "approved", error_closed_by: "u-nina" } });
    expect(r).toEqual({ claimed: false, task: null });
  });

  it("refuses a patch without error_closed_by — the trigger would reject it anyway", async () => {
    const sb = fakeSupabase([]);
    await expect(
      claimErrorFoundClose(sb, { taskId: "t1", patch: { status: "approved" } }),
    ).rejects.toThrow(/error_closed_by/);
  });
});
