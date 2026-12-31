import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  REGARDING_KINDS, isMoneyApproval, MONEY_APPROVAL_READER_ROLES, canViewMoneyApprovals, isMoneyApprovalForReader,
  historyStatus, approvalHistoryRows, filterApprovalHistory, historyFilterOptions, regardingPayload, dayPayFormError, extraPayRows, payWorkers,
  PAY_STATUS_LABELS,
} from "@/lib/approvalHistory";
import { APPROVAL_CATEGORIES } from "@/lib/taskApprovals";

const MIG_DIR = join(process.cwd(), "supabase", "migrations");
const MIG_FILE = readdirSync(MIG_DIR).find((f) => f.endsWith("_approval_regarding_and_holiday_pay.sql"));
const MIG = readFileSync(join(MIG_DIR, MIG_FILE), "utf8").replace(/^--.*$/gm, "");

describe("SQL twins (no drift)", () => {
  it("regarding kinds equal the task_regarding_kind_check list", () => {
    const m = MIG.match(/task_regarding_kind_check check \([\s\S]*?in \(([^)]+)\)/);
    const sql = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(REGARDING_KINDS.map((k) => k.value)).toEqual(sql);
  });
  it("the category CHECK equals the form's list plus task_extension", () => {
    // The NEWEST migration that rewrites the CHECK is the live list (reimbursement was added by a later file).
    const latest = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql"))
      .filter((f) => /add constraint task_approval_category_check/.test(readFileSync(join(MIG_DIR, f), "utf8"))).sort().pop();
    const LATEST = readFileSync(join(MIG_DIR, latest), "utf8").replace(/^--.*$/gm, "");
    const m = LATEST.match(/add constraint task_approval_category_check[\s\S]*?array\[([^\]]+)\]/);
    const sql = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect(sql).toEqual([...APPROVAL_CATEGORIES.map((c) => c.value), "task_extension"].sort());
  });
  it("money reader roles equal can_view_money_approvals()", () => {
    const fn = MIG.slice(MIG.indexOf("function public.can_view_money_approvals"));
    const m = fn.match(/_has_functional_role\(array\[([^\]]+)\]/);
    expect([...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toEqual(MONEY_APPROVAL_READER_ROLES);
  });
  it("the no-money-unless-amount categories equal approval_is_money()", () => {
    const fn = MIG.slice(MIG.indexOf("function public.approval_is_money"));
    expect(fn.slice(0, 600)).toMatch(/'policy_exception',\s*'other'/);
    expect(fn.slice(0, 600)).toMatch(/task_extension/);
  });
  it("every engine status has a plain-words label", () => {
    const m = MIG.match(/status\s+text not null check \(status in \(([^)]+)\)/);
    for (const st of [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])) expect(PAY_STATUS_LABELS[st]).toBeTruthy();
  });
  it("the accountant read is SELECT only: update / delete policies are not touched", () => {
    expect(MIG).toMatch(/alter policy task_select on public\.task/);
    expect(MIG).not.toMatch(/alter policy task_update|alter policy task_delete|create policy task_/);
  });
  it("the engine is not callable by a signed-in login; preview is", () => {
    expect(MIG).toMatch(/revoke all on function public\.approval_pay_rate_sync\(uuid, uuid, boolean\) from public, anon, authenticated/);
    expect(MIG).toMatch(/grant execute on function public\.approval_pay_rate_preview\(uuid\) to authenticated/);
  });
});

describe("isMoneyApproval", () => {
  it("finance / purchasing / people categories are money", () => {
    for (const c of ["refund", "write_off", "bonus", "holiday_pay", "equipment", "rate_exception"]) {
      expect(isMoneyApproval({ approval_category: c })).toBe(true);
    }
  });
  it("policy exception / other only with an amount above $0", () => {
    expect(isMoneyApproval({ approval_category: "other" })).toBe(false);
    expect(isMoneyApproval({ approval_category: "other", approval_amount: 0 })).toBe(false);
    expect(isMoneyApproval({ approval_category: "policy_exception", approval_amount: 25 })).toBe(true);
  });
  it("extension requests never", () => {
    expect(isMoneyApproval({ approval_category: "task_extension", approval_amount: 5 })).toBe(false);
  });
});

describe("accountant visibility", () => {
  it("primary or additional accounting_manager", () => {
    expect(canViewMoneyApprovals({ functionalRole: "accounting_manager" })).toBe(true);
    expect(canViewMoneyApprovals({ functionalRole: "placement_agent", additionalRoles: ["accounting_manager"] })).toBe(true);
    expect(canViewMoneyApprovals({ functionalRole: "compliance_manager" })).toBe(false);
    expect(canViewMoneyApprovals({})).toBe(false);
  });
  it("only approval requests about money", () => {
    const appr = { task_type: "approval_request", approval_category: "refund" };
    expect(isMoneyApprovalForReader(appr, true)).toBe(true);
    expect(isMoneyApprovalForReader(appr, false)).toBe(false);
    expect(isMoneyApprovalForReader({ task_type: "task", approval_category: "refund" }, true)).toBe(false);
  });
});

describe("history filters", () => {
  const rows = [
    { id: "1", task_type: "approval_request", status: "approved", approval_category: "holiday_pay", assigned_by: "u1", approved_by: "x1", regarding_kind: "caregiver", regarding_staff_id: "s1", title: "Christmas pay", created_at: "2026-12-20T10:00:00Z", closed_at: "2026-12-21T10:00:00Z" },
    { id: "2", task_type: "approval_request", status: "pending", approval_category: "refund", assigned_by: "u2", title: "Refund", created_at: "2026-12-22T10:00:00Z" },
    { id: "3", task_type: "approval_request", status: "rework", approval_category: "bonus", assigned_by: "u1", title: "Bonus", created_at: "2026-12-01T10:00:00Z" },
    { id: "4", task_type: "approval_request", approval_category: "task_extension", status: "pending", title: "More time" },
    { id: "5", task_type: "task", status: "pending", title: "Plain" },
  ];
  const names = { nameFor: (id) => ({ u1: "Alpha Requester", u2: "Beta Requester", x1: "Exec Person" })[id] || "", staffNameFor: (id) => (id === "s1" ? "Dyl Worker" : "") };
  const hist = approvalHistoryRows(rows);
  it("lists approval requests only, no extension requests", () => {
    expect(hist.map((r) => r.id)).toEqual(["1", "2", "3"]);
  });
  it("status buckets: rework = declined", () => {
    expect(historyStatus(rows[2])).toBe("declined");
    expect(historyStatus(rows[1])).toBe("waiting");
  });
  it("filters by submitter, approver, type, about-kind and status", () => {
    expect(filterApprovalHistory(hist, { submittedBy: "u1" }, names).map((r) => r.id)).toEqual(["1", "3"]);
    expect(filterApprovalHistory(hist, { approvedBy: "x1" }, names).map((r) => r.id)).toEqual(["1"]);
    expect(filterApprovalHistory(hist, { category: "refund" }, names).map((r) => r.id)).toEqual(["2"]);
    expect(filterApprovalHistory(hist, { regardingKind: "caregiver" }, names).map((r) => r.id)).toEqual(["1"]);
    expect(filterApprovalHistory(hist, { status: "declined" }, names).map((r) => r.id)).toEqual(["3"]);
  });
  it("search matches the worker's name, the approver's name and the subject", () => {
    expect(filterApprovalHistory(hist, { search: "dyl" }, names).map((r) => r.id)).toEqual(["1"]);
    expect(filterApprovalHistory(hist, { search: "exec person" }, names).map((r) => r.id)).toEqual(["1"]);
    expect(filterApprovalHistory(hist, { search: "refund" }, names).map((r) => r.id)).toEqual(["2"]);
  });
  it("quick-click options come from the rows", () => {
    const o = historyFilterOptions(hist, names.nameFor);
    expect(o.submitters.map((x) => x.label)).toEqual(["Alpha Requester", "Beta Requester"]);
    expect(o.approvers.map((x) => x.label)).toEqual(["Exec Person"]);
  });
});

describe("form payload", () => {
  it("nobody → all null", () => {
    expect(regardingPayload({})).toEqual({ regarding_kind: null, regarding_staff_id: null, regarding_user_id: null, approval_day_rate: null, approval_pay_dates: null });
  });
  it("caregiver with day pay: dates de-duplicated and sorted", () => {
    expect(regardingPayload({ regarding_kind: "caregiver", regarding_staff_id: "s1", approval_day_rate: "250", approval_pay_dates: ["2026-12-26", "2026-12-25", "2026-12-25"] }))
      .toEqual({ regarding_kind: "caregiver", regarding_staff_id: "s1", regarding_user_id: null, approval_day_rate: 250, approval_pay_dates: ["2026-12-25", "2026-12-26"] });
  });
  it("a login link only for leadership; a resident request carries no staff", () => {
    expect(regardingPayload({ regarding_kind: "caregiver", regarding_user_id: "u" }).regarding_user_id).toBe(null);
    expect(regardingPayload({ regarding_kind: "leadership", regarding_user_id: "u" }).regarding_user_id).toBe("u");
    expect(regardingPayload({ regarding_kind: "resident", regarding_staff_id: "s1", approval_day_rate: "9", approval_pay_dates: ["2026-12-25"] }))
      .toMatchObject({ regarding_staff_id: null, approval_day_rate: null });
  });
  it("day pay validation", () => {
    expect(dayPayFormError({ rate: "", dates: [] })).toBe("");
    expect(dayPayFormError({ rate: "250", dates: ["2026-12-25"] })).toMatch(/worker/);
    expect(dayPayFormError({ rate: "0", dates: ["2026-12-25"], staffId: "s" })).toMatch(/total pay for the day/);
    expect(dayPayFormError({ rate: "250", dates: [], staffId: "s" })).toMatch(/at least one/);
    expect(dayPayFormError({ rate: "250", dates: ["2026-12-25"], staffId: "s" })).toBe("");
  });
  it("several workers: each needs a worker and their own total, no repeats", () => {
    const base = { rate: "250", dates: ["2026-12-25"], staffId: "s" };
    expect(dayPayFormError({ ...base, extra: [{ staff_id: "t", rate: "300" }] })).toBe("");
    expect(dayPayFormError({ ...base, extra: [{ staff_id: "", rate: "300" }] })).toMatch(/Pick a worker/);
    expect(dayPayFormError({ ...base, extra: [{ staff_id: "s", rate: "300" }] })).toMatch(/only once/);
    expect(dayPayFormError({ ...base, extra: [{ staff_id: "t", rate: "" }] })).toMatch(/each worker's total/);
    expect(dayPayFormError({ ...base, extra: [{ staff_id: "", rate: "" }] })).toBe("");
  });
  it("several workers: payload pairs ids with rounded totals; rows round-trip", () => {
    const p = regardingPayload({ regarding_kind: "caregiver", regarding_staff_id: "s1", approval_day_rate: "250", approval_pay_dates: ["2026-12-25"],
      approval_pay_extra: [{ staff_id: "s2", rate: "300.555" }, { staff_id: "", rate: "" }, { staff_id: "s1", rate: "9" }] });
    expect(regardingPayload({ regarding_kind: "caregiver", regarding_staff_id: "s1", approval_day_rate: "250", approval_pay_dates: ["2026-12-25"] }))
      .not.toHaveProperty("approval_pay_staff_ids");
    expect(p.approval_pay_staff_ids).toEqual(["s2"]);
    expect(p.approval_pay_staff_rates).toEqual([300.56]);
    expect(extraPayRows({ approval_pay_staff_ids: ["s2"], approval_pay_staff_rates: [300] })).toEqual([{ staff_id: "s2", rate: "300" }]);
    expect(payWorkers({ regarding_staff_id: "s1", approval_day_rate: 250, approval_pay_staff_ids: ["s2"], approval_pay_staff_rates: [300] }))
      .toEqual([{ staff_id: "s1", rate: 250 }, { staff_id: "s2", rate: 300 }]);
  });
  it("the several-workers migration keeps each worker's own rate and blocks changes after approval", () => {
    const f = readdirSync(MIG_DIR).find((x) => x.endsWith("_holiday_pay_several_workers.sql"));
    const m = readFileSync(join(MIG_DIR, f), "utf8");
    expect(m).toMatch(/approval_pay_rate_for\(/);
    expect(m).toMatch(/c\.staff_id = any \(v_workers\)/);
    expect(m).toMatch(/approval_pay_staff_ids/);
    expect(m).toMatch(/revoke all on function public\.approval_pay_workers\(uuid, uuid\[\]\) from public, anon/);
  });
});
