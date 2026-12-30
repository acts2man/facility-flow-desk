import { describe, it, expect, vi } from "vitest";
import {
  needsAcknowledgment,
  isAcknowledged,
  isUnacknowledged,
  canAcknowledge,
  acknowledgePatch,
  ACK_FILTER_ALL,
  ACK_FILTER_UNACKNOWLEDGED,
  ACK_FILTER_ACKNOWLEDGED,
  ACK_FILTER_NOT_APPLICABLE,
  ackFilterMatches,
} from "@/lib/taskAcknowledge";
import {
  DEPARTMENTS,
  INSURANCE_VERIFICATION_ASSIGNEE_KEY,
  TASK_ROUTING_CONFIG_KEYS,
  departmentAssigneeValue,
  parseDepartmentValue,
  departmentLabel,
  configMapFromRows,
  resolveConfiguredUser,
  resolveDepartmentAssignee,
  departmentFallbackDetail,
  taskRoutingHealth,
  taskRoutingIssueMessage,
} from "@/lib/taskDepartments";
import {
  REASSIGN_STATUS_PENDING,
  REASSIGN_STATUS_REASSIGNED,
  REASSIGN_STATUS_DECLINED,
  pendingRequestFor,
  pendingRequests,
  canRequestReassignment,
  reassignmentRecipients,
  newRequestRow,
  claimReassignmentDecision,
  OPERATIONS_ROLE as REASSIGN_OPERATIONS_ROLE,
} from "@/lib/taskReassignment";
import { OPERATIONS_ROLE, OPERATIONS_FALLBACK_ROLE, errorFoundRecipients } from "@/lib/taskErrorFound";
import { canReassignTask, canEditTask } from "@/lib/permissions";
import {
  TASK_TYPE_INSURANCE_VERIFICATION,
  VERIFICATION_OUTCOMES,
  VERIFICATION_OUTCOME_ACTIVE,
  VERIFICATION_OUTCOME_LAPSED,
  VERIFICATION_OUTCOME_UNABLE,
  outcomeLabel,
  periodOf,
  periodLabel,
  canRecordOutcome,
  recordOutcomePatch,
  verificationRollup,
  verificationPeriods,
} from "@/lib/insuranceVerification";
import {
  TASK_TYPE_OPTIONS,
  TASK_TYPE_FILTER_OPTIONS,
  taskTypeBucket,
  taskTypeLabel,
  isInsuranceVerification,
} from "@/lib/taskTypes";
import { canCloseFromAssigneeSeat } from "@/lib/taskApprovals";
import { statusLabelFor } from "@/lib/taskDisplay";

// The five task-module additions — the pure half. The database half
// (columns, the reassignment table, the verification generator, the trigger's
// Rule 3) is proven by supabase/tests/task_flow via scripts/verify-task-sql.sh.

const CREATOR = "u_creator";
const ASSIGNEE = "u_assignee";
const REVIEWER = "u_reviewer";
const OPS = "u_ops";
const OWNER = "u_owner";

const users = [
  { id: CREATOR, email: "creator@x.com", is_active: true },
  { id: ASSIGNEE, email: "Assignee@x.com", is_active: true },
  { id: REVIEWER, email: "reviewer@x.com", is_active: true },
  { id: OPS, email: "ops@x.com", is_active: true },
  { id: OWNER, email: "owner@x.com", is_active: true },
  { id: "u_gone", email: "gone@x.com", is_active: false },
];
const rolesFor = (u) => ({
  [OPS]: ["executive_director", "operations"],
  [OWNER]: ["app_manager"],
  [REVIEWER]: ["executive_director"],
}[u.id] || ["placement_agent"]);

const task = (over = {}) => ({
  id: "t1",
  assigned_by: CREATOR,
  assigned_to: ASSIGNEE,
  reviewer_id: REVIEWER,
  status: "pending",
  ...over,
});

// ── 1. Acknowledge ───────────────────────────────────────────────────────────
describe("acknowledge", () => {
  it("is owed only where the creator is not the assignee", () => {
    expect(needsAcknowledgment(task())).toBe(true);
    expect(needsAcknowledgment(task({ assigned_by: ASSIGNEE }))).toBe(false);
    expect(needsAcknowledgment(task({ assigned_by: null }))).toBe(false);
    // approval requests / error reports carry assigned_to = assigned_by
    expect(needsAcknowledgment(task({ task_type: "approval_request", assigned_by: ASSIGNEE }))).toBe(false);
  });

  it("reads the receipt off acknowledged_at and knows the filterable state", () => {
    expect(isAcknowledged(task())).toBe(false);
    expect(isAcknowledged(task({ acknowledged_at: "2026-09-09T10:00:00Z" }))).toBe(true);
    expect(isUnacknowledged(task())).toBe(true);
    expect(isUnacknowledged(task({ status: "submitted" }))).toBe(true);
    expect(isUnacknowledged(task({ status: "approved" }))).toBe(false);
    expect(isUnacknowledged(task({ assigned_by: ASSIGNEE }))).toBe(false);
  });

  it("lets only the assignee seat acknowledge, once, on live work", () => {
    expect(canAcknowledge({ task: task(), userId: ASSIGNEE })).toBe(true);
    expect(canAcknowledge({ task: task(), userId: CREATOR })).toBe(false);
    expect(canAcknowledge({ task: task(), userId: REVIEWER })).toBe(false);
    // coverage widens the seat
    expect(canAcknowledge({ task: task(), userId: "u_backup", coveredIds: new Set([ASSIGNEE]) })).toBe(true);
    expect(canAcknowledge({ task: task({ acknowledged_at: "x" }), userId: ASSIGNEE })).toBe(false);
    expect(canAcknowledge({ task: task({ status: "approved" }), userId: ASSIGNEE })).toBe(false);
    expect(canAcknowledge({ task: task({ assigned_by: ASSIGNEE }), userId: ASSIGNEE })).toBe(false);
  });

  it("writes exactly the two receipt columns and nothing else", () => {
    expect(acknowledgePatch(ASSIGNEE, "2026-09-09T10:00:00Z")).toEqual({
      acknowledged_at: "2026-09-09T10:00:00Z",
      acknowledged_by: ASSIGNEE,
    });
  });

  it("never gates closing: an unacknowledged task still submits from the assignee seat", () => {
    expect(canCloseFromAssigneeSeat({ task: task(), userId: ASSIGNEE })).toBe(true);
  });

  it("filters", () => {
    const unack = task();
    const ack = task({ acknowledged_at: "x", acknowledged_by: ASSIGNEE });
    const self = task({ assigned_by: ASSIGNEE });
    expect(ackFilterMatches(unack, ACK_FILTER_ALL)).toBe(true);
    expect(ackFilterMatches(unack, ACK_FILTER_UNACKNOWLEDGED)).toBe(true);
    expect(ackFilterMatches(ack, ACK_FILTER_UNACKNOWLEDGED)).toBe(false);
    expect(ackFilterMatches(ack, ACK_FILTER_ACKNOWLEDGED)).toBe(true);
    expect(ackFilterMatches(self, ACK_FILTER_ACKNOWLEDGED)).toBe(false);
    expect(ackFilterMatches(self, ACK_FILTER_NOT_APPLICABLE)).toBe(true);
    expect(ackFilterMatches(unack, ACK_FILTER_NOT_APPLICABLE)).toBe(false);
  });
});

// ── 2. Reassignment ──────────────────────────────────────────────────────────
describe("reassignment gate (canReassignTask)", () => {
  it("is the exec tier or the operations token, and nobody else", () => {
    expect(canReassignTask("executive_director")).toBe(true);
    expect(canReassignTask("app_manager")).toBe(true);
    expect(canReassignTask("resident_services_coordinator", ["operations"])).toBe(true);
    expect(canReassignTask("Executive_Director", [])).toBe(true);
    expect(canReassignTask("resident_services_coordinator")).toBe(false);
    expect(canReassignTask("accounting_manager", ["placement_agent"])).toBe(false);
    expect(canReassignTask("home_director")).toBe(true); // owner decision 2026-12-30
    expect(canReassignTask("home_admin")).toBe(false);
    expect(canReassignTask(null, null)).toBe(false);
  });

  it("uses the SAME token string Error Found routes on", () => {
    expect(canReassignTask("caregiver", [OPERATIONS_ROLE])).toBe(true);
    expect(REASSIGN_OPERATIONS_ROLE).toBe(OPERATIONS_ROLE);
    expect(OPERATIONS_ROLE).toBe("operations");
  });

  it("is narrower than edit: a creator or reviewer can still edit but not reassign", () => {
    const t = task();
    expect(canEditTask(t, { id: CREATOR }, "placement_agent")).toBe(true);
    expect(canReassignTask("placement_agent", [])).toBe(false);
    expect(canEditTask(t, { id: REVIEWER }, "caregiver")).toBe(true);
    expect(canReassignTask("caregiver", [])).toBe(false);
  });
});

describe("reassignment requests", () => {
  const req = (over = {}) => ({
    id: "r1", task_id: "t1", requested_by: ASSIGNEE, reason: "belongs to accounting",
    status: REASSIGN_STATUS_PENDING, requested_at: "2026-09-09T10:00:00Z", ...over,
  });

  it("finds the one open request per task and lists the open queue oldest first", () => {
    const rows = [
      req({ id: "r_old", task_id: "t2", requested_at: "2026-09-01T00:00:00Z" }),
      req({ id: "r_done", status: REASSIGN_STATUS_DECLINED }),
      req(),
    ];
    expect(pendingRequestFor(rows, "t1")?.id).toBe("r1");
    expect(pendingRequestFor(rows, "t9")).toBe(null);
    expect(pendingRequests(rows).map((r) => r.id)).toEqual(["r_old", "r1"]);
  });

  it("lets the assignee seat file one, only on live work, only when none is open", () => {
    expect(canRequestReassignment({ task: task(), userId: ASSIGNEE, requests: [] })).toBe(true);
    expect(canRequestReassignment({ task: task(), userId: "u_backup", coveredIds: new Set([ASSIGNEE]), requests: [] })).toBe(true);
    expect(canRequestReassignment({ task: task(), userId: CREATOR, requests: [] })).toBe(false);
    expect(canRequestReassignment({ task: task(), userId: ASSIGNEE, requests: [req()] })).toBe(false);
    expect(canRequestReassignment({ task: task({ status: "submitted" }), userId: ASSIGNEE, requests: [] })).toBe(false);
    expect(canRequestReassignment({ task: task({ status: "approved" }), userId: ASSIGNEE, requests: [] })).toBe(false);
  });

  it("builds a row that never touches assigned_to and refuses an empty reason", () => {
    const row = newRequestRow({ task: task(), userId: ASSIGNEE, reason: "  belongs to accounting " });
    expect(row).toEqual({
      task_id: "t1", requested_by: ASSIGNEE, previous_assignee_id: ASSIGNEE,
      reason: "belongs to accounting", status: REASSIGN_STATUS_PENDING,
    });
    expect("assigned_to" in row).toBe(false);
    expect(() => newRequestRow({ task: task(), userId: ASSIGNEE, reason: "   " })).toThrow(/reason/i);
  });

  it("routes to the Operations seat exactly as Error Found does", () => {
    const a = reassignmentRecipients({ users, rolesFor, requesterId: ASSIGNEE });
    const b = errorFoundRecipients({ users, rolesFor, requesterId: ASSIGNEE });
    expect(a.recipients.map((u) => u.id)).toEqual([OPS]);
    expect(a).toEqual(b);
    // no holder → platform owner, flagged
    const noOps = (u) => (u.id === OPS ? ["executive_director"] : rolesFor(u));
    const c = reassignmentRecipients({ users, rolesFor: noOps, requesterId: ASSIGNEE });
    expect(c.fallback).toBe(true);
    expect(c.recipients.map((u) => u.id)).toEqual([OWNER]);
    expect(rolesFor({ id: OWNER })).toContain(OPERATIONS_FALLBACK_ROLE);
  });

  it("decides first-wins through a conditional update on status = pending", async () => {
    const calls = [];
    const chain = {
      update: (patch) => { calls.push(["update", patch]); return chain; },
      eq: (col, val) => { calls.push(["eq", col, val]); return chain; },
      select: async () => ({ data: [], error: null }),
    };
    const supabase = { from: (t) => { calls.push(["from", t]); return chain; } };
    const res = await claimReassignmentDecision(supabase, {
      requestId: "r1",
      patch: { status: REASSIGN_STATUS_REASSIGNED, resolved_by: OPS, resolved_at: "x", new_assignee_id: REVIEWER },
    });
    expect(res.claimed).toBe(false);
    expect(calls).toContainEqual(["from", "task_reassignment_request"]);
    expect(calls).toContainEqual(["eq", "id", "r1"]);
    expect(calls).toContainEqual(["eq", "status", REASSIGN_STATUS_PENDING]);
    await expect(claimReassignmentDecision(supabase, { requestId: "r1", patch: { status: REASSIGN_STATUS_PENDING } }))
      .rejects.toThrow();
    expect(await claimReassignmentDecision(supabase, { requestId: null, patch: { status: "declined" } }))
      .toEqual({ claimed: false, request: null });
  });
});

// ── 3 / 4. Departments ───────────────────────────────────────────────────────
describe("departments", () => {
  const config = configMapFromRows([
    { key: "task_department_default_resident_services", value: "assignee@X.com" },
    { key: "task_department_default_accounting", value: "gone@x.com" },
    // office deliberately unset
    { key: INSURANCE_VERIFICATION_ASSIGNEE_KEY, value: "assignee@x.com" },
  ]);

  it("offers exactly three departments with one config key each", () => {
    expect(DEPARTMENTS.map((d) => d.key)).toEqual(["resident_services", "accounting", "office"]);
    expect(DEPARTMENTS.map((d) => d.label)).toEqual(["Resident Services", "Accounting", "Office"]);
    expect(DEPARTMENTS.map((d) => d.seat)).toEqual(["RSC", "Accountant", "Office Assistant"]);
    expect(TASK_ROUTING_CONFIG_KEYS).toEqual([
      "task_department_default_resident_services",
      "task_department_default_accounting",
      "task_department_default_office",
      "insurance_verification_default_assignee",
    ]);
  });

  it("encodes a department in the assignee select without colliding with a user id", () => {
    expect(departmentAssigneeValue("office")).toBe("dept:office");
    expect(parseDepartmentValue("dept:office")).toBe("office");
    expect(parseDepartmentValue("dept:nope")).toBe(null);
    expect(parseDepartmentValue(ASSIGNEE)).toBe(null);
    expect(parseDepartmentValue("")).toBe(null);
    expect(departmentLabel("resident_services")).toBe("Resident Services");
  });

  it("resolves a configured seat to the ACTIVE user, case-insensitively", () => {
    expect(resolveConfiguredUser("ASSIGNEE@x.com", users)?.id).toBe(ASSIGNEE);
    expect(resolveConfiguredUser("gone@x.com", users)).toBe(null);
    expect(resolveConfiguredUser("", users)).toBe(null);
    const r = resolveDepartmentAssignee({ departmentKey: "resident_services", config, users, rolesFor });
    expect(r).toEqual({ user: users[1], fallback: false, reason: null, configuredEmail: "assignee@X.com" });
  });

  it("never drops an unconfigured or inactive seat: platform owner + a reason", () => {
    const office = resolveDepartmentAssignee({ departmentKey: "office", config, users, rolesFor });
    expect(office.fallback).toBe(true);
    expect(office.reason).toBe("unconfigured");
    expect(office.user?.id).toBe(OWNER);
    const acct = resolveDepartmentAssignee({ departmentKey: "accounting", config, users, rolesFor });
    expect(acct.fallback).toBe(true);
    expect(acct.reason).toBe("inactive");
    expect(acct.user?.id).toBe(OWNER);
    expect(departmentFallbackDetail({ departmentKey: "office", reason: "unconfigured", routedToName: "Troy" }))
      .toBe("Office has no default assignee configured — assigned to the platform owner (Troy) instead");
    expect(departmentFallbackDetail({ departmentKey: "accounting", reason: "inactive", configuredEmail: "gone@x.com", routedToName: null }))
      .toBe("Accounting default assignee gone@x.com is not an active user — nobody could be assigned");
    // no owner either → user null, still not silent
    const noOwner = (u) => (u.id === OWNER ? [] : rolesFor(u));
    expect(resolveDepartmentAssignee({ departmentKey: "office", config, users, rolesFor: noOwner }).user).toBe(null);
    expect(resolveDepartmentAssignee({ departmentKey: "bogus", config, users, rolesFor }).reason).toBe("unknown_department");
  });

  it("reports routing health per seat for System Health", () => {
    const rows = taskRoutingHealth({ config, users });
    expect(rows.map((r) => [r.key, r.status])).toEqual([
      ["task_department_default_resident_services", "ok"],
      ["task_department_default_accounting", "inactive"],
      ["task_department_default_office", "unconfigured"],
      ["insurance_verification_default_assignee", "ok"],
    ]);
    expect(taskRoutingIssueMessage(rows[0])).toBe(null);
    expect(taskRoutingIssueMessage(rows[2])).toMatch(/Office department: no Office Assistant is configured/);
    expect(taskRoutingIssueMessage(rows[1])).toMatch(/gone@x.com\) is not an active user/);
  });
});

// ── 5. Insurance verification ────────────────────────────────────────────────
describe("insurance verification", () => {
  const iv = (over = {}) => ({
    id: "v1", task_type: TASK_TYPE_INSURANCE_VERIFICATION, status: "pending",
    assigned_to: ASSIGNEE, assigned_by: null, reviewer_id: null,
    verification_period: "2026-09", due_date: "2026-09-04", ...over,
  });

  it("is a filter bucket, never a creatable type", () => {
    expect(TASK_TYPE_OPTIONS.map((o) => o.value)).not.toContain(TASK_TYPE_INSURANCE_VERIFICATION);
    expect(TASK_TYPE_FILTER_OPTIONS.map((o) => o.value)).toContain(TASK_TYPE_INSURANCE_VERIFICATION);
    expect(taskTypeBucket(iv())).toBe(TASK_TYPE_INSURANCE_VERIFICATION);
    expect(taskTypeLabel(iv())).toBe("Insurance verification");
    expect(isInsuranceVerification(iv())).toBe(true);
    expect(isInsuranceVerification(task())).toBe(false);
  });

  it("never closes from the queue: the assignee-seat close is refused", () => {
    expect(canCloseFromAssigneeSeat({ task: iv(), userId: ASSIGNEE })).toBe(false);
  });

  it("has three outcomes and reads them back on the status badge", () => {
    expect(VERIFICATION_OUTCOMES.map((o) => o.value)).toEqual(["active", "lapsed", "unable_to_verify"]);
    expect(outcomeLabel(VERIFICATION_OUTCOME_UNABLE)).toBe("Unable to verify");
    expect(statusLabelFor(iv())).toBe("To verify");
    expect(statusLabelFor(iv({ status: "approved", verification_outcome: "active" }))).toBe("Verified: active");
    expect(statusLabelFor(iv({ status: "approved", verification_outcome: "lapsed" }))).toBe("Lapsed");
    expect(statusLabelFor(iv({ status: "cancelled" }))).toBe("Cancelled");
  });

  it("lets the assignee seat or the edit tier record, on live work only", () => {
    expect(canRecordOutcome({ task: iv(), userId: ASSIGNEE })).toBe(true);
    expect(canRecordOutcome({ task: iv(), userId: "u_backup", coveredIds: new Set([ASSIGNEE]) })).toBe(true);
    expect(canRecordOutcome({ task: iv(), userId: CREATOR })).toBe(false);
    expect(canRecordOutcome({ task: iv(), userId: CREATOR, mayEdit: true })).toBe(true);
    expect(canRecordOutcome({ task: iv({ status: "approved" }), userId: ASSIGNEE })).toBe(false);
    expect(canRecordOutcome({ task: task(), userId: ASSIGNEE })).toBe(false);
  });

  it("closes WITH the outcome in one write, and requires a note unless active", () => {
    const p = recordOutcomePatch({ outcome: VERIFICATION_OUTCOME_ACTIVE, note: "", nowIso: "T" });
    expect(p).toEqual({
      status: "approved", verification_outcome: "active", verification_note: null,
      reviewed_at: "T", closed_at: "T", last_activity_at: "T",
    });
    expect(() => recordOutcomePatch({ outcome: VERIFICATION_OUTCOME_LAPSED, note: " " })).toThrow(/note is required/i);
    expect(recordOutcomePatch({ outcome: VERIFICATION_OUTCOME_LAPSED, note: "termed 8/31" }).verification_note).toBe("termed 8/31");
    expect(() => recordOutcomePatch({ outcome: "maybe" })).toThrow(/outcome/i);
  });

  it("rolls a month up: verified / outstanding / lapsed / unable, rows by due date", () => {
    const rows = [
      iv({ id: "a", status: "approved", verification_outcome: "active", due_date: "2026-09-08" }),
      iv({ id: "b" }),
      iv({ id: "c", status: "approved", verification_outcome: "lapsed", due_date: "2026-09-03" }),
      iv({ id: "d", status: "approved", verification_outcome: "unable_to_verify" }),
      iv({ id: "e", status: "cancelled" }),
      iv({ id: "f", verification_period: "2026-08" }),
      task({ id: "g" }),
    ];
    const r = verificationRollup(rows, "2026-09");
    expect([r.raised, r.verifiedActive, r.outstanding, r.lapsed, r.unableToVerify, r.cancelled]).toEqual([5, 1, 1, 1, 1, 1]);
    expect(r.rows.map((t) => t.id)).toEqual(["c", "b", "d", "e", "a"]);
    expect(verificationPeriods(rows)).toEqual(["2026-09", "2026-08"]);
    expect(periodOf("2026-09-09")).toBe("2026-09");
    expect(periodLabel("2026-09")).toBe("September 2026");
    expect(periodLabel("junk")).toBe("junk");
  });

  it("keeps vi in scope for the mock helpers above", () => {
    expect(typeof vi.fn).toBe("function");
  });
});
