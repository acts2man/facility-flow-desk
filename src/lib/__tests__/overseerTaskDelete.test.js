// The Delete button rule for an Administrator Overseer (client mirror of public.overseer_can_delete_task()), pinned against the
// migration text so the two cannot drift. The database is the control; this only decides whether the button is SHOWN.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canOverseerDeleteTask, isPlainHandMadeTask, isUntouchedTask, OVERSEER_ROLE,
} from "@/lib/overseerTaskDelete";
import { canDeleteTask } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261207011500_overseer_task_delete_rule.sql"), "utf8");
const TASKS_PAGE = fs.readFileSync(path.join(ROOT, "src/pages/Tasks.jsx"), "utf8");

const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const mine = (over = {}) => ({
  id: "t1", task_type: "task", source: "manual", source_entity_type: null, source_entity_id: null,
  created_by_user_id: ME, assigned_by: ME, assigned_to: ME, status: "pending",
  submitted_at: null, first_submitted_at: null, reviewed_at: null, closed_at: null, rework_count: 0, ...over,
});
const forOther = (over = {}) => mine({ assigned_to: OTHER, ...over });
const can = (task, comments = [], role = OVERSEER_ROLE, userId = ME) => canOverseerDeleteTask(task, userId, role, comments);
const canRaw = (task, comments, role) => canOverseerDeleteTask(task, ME, role, comments);

describe("case (1): she created it and it is assigned to her", () => {
  it("shows Delete at any status, and with comments from others", () => {
    for (const status of ["pending", "submitted", "rework", "approved", "cancelled"]) expect(can(mine({ status }))).toBe(true);
    expect(can(mine({ status: "approved", submitted_at: "x", first_submitted_at: "x", reviewed_at: "x", closed_at: "x", rework_count: 3 }), [{ author_id: OTHER }])).toBe(true);
    expect(can(mine({ task_type: null }))).toBe(true);
  });
  it("does not need the comments to have loaded", () => {
    expect(can(mine(), null)).toBe(true);
    expect(canRaw(mine(), undefined, OVERSEER_ROLE)).toBe(true);
  });
});

describe("case (2): she created it for someone else, only while untouched", () => {
  it("shows Delete when untouched, with no comments or only hers", () => {
    expect(can(forOther(), [])).toBe(true);
    expect(can(forOther(), [{ author_id: ME }, { author_id: ME }])).toBe(true);
  });
  it("acknowledging, reassigning and snoozing do not count as touching it (owner decision)", () => {
    expect(can(forOther({ acknowledged_at: "x", acknowledged_by: OTHER, snoozed_until: "2026-12-30" }), [])).toBe(true);
  });
  it("hides it after a comment from anyone else (a comment with no author counts as someone else)", () => {
    expect(can(forOther(), [{ author_id: OTHER }])).toBe(false);
    expect(can(forOther(), [{ author_id: ME }, { author_id: null }])).toBe(false);
  });
  it("hides it after submit, send-back, review, close, rework or approval", () => {
    for (const over of [
      { status: "submitted", submitted_at: "x" }, { first_submitted_at: "x" }, { reviewed_at: "x" }, { closed_at: "x" },
      { status: "rework", rework_count: 1 }, { rework_count: 1 }, { status: "approved" }, { status: "cancelled" },
    ]) expect(can(forOther(over), [])).toBe(false);
  });
  it("fails closed while the comments are loading or unknown", () => {
    expect(can(forOther(), null)).toBe(false);
    expect(canRaw(forOther(), undefined, OVERSEER_ROLE)).toBe(false);
  });
  it("needs somebody to hand it to", () => {
    expect(can(mine({ assigned_to: null }), [])).toBe(false);
  });
});

describe("what she can never delete", () => {
  it("a task someone else assigned to her, or created by someone else", () => {
    expect(can(mine({ assigned_by: OTHER, created_by_user_id: OTHER }))).toBe(false);
    expect(can(mine({ assigned_by: OTHER }))).toBe(false);                     // created by her, assigned_by changed since
    expect(can(mine({ created_by_user_id: OTHER }))).toBe(false);              // assigned_by re-pointed at her
  });
  it("any task with no stamp: every task that existed before the migration, system writers, or a column that is not there yet", () => {
    expect(can(mine({ created_by_user_id: null }))).toBe(false);
    expect(can(forOther({ created_by_user_id: null }), [])).toBe(false);
    const noColumn = mine(); delete noColumn.created_by_user_id;
    expect(can(noColumn)).toBe(false);
  });
  it("system-made types, other sources and tasks with a source entity, even when stamped and self-assigned", () => {
    for (const task_type of ["approval_request", "walkthrough_item", "mar_check_item", "past_due_timesheets", "recurring_task", "error_found",
      "discharge_billing_review", "legal_case", "permit_item", "licensing_item", "cash_envelope_pickup", "birthday_report"]) {
      expect(can(mine({ task_type }))).toBe(false);
    }
    for (const source of ["auto", "timecard_reject", "unavailability_decision", "system_alert", null]) expect(can(mine({ source }))).toBe(false);
    expect(can(mine({ source_entity_type: "error_found_report" }))).toBe(false);
    expect(can(mine({ source_entity_id: OTHER }))).toBe(false);
  });
  it("is for the overseer role only, and needs a signed-in user and a task", () => {
    for (const role of ["executive_director", "app_manager", "home_director", "caregiver", null, undefined]) expect(canRaw(mine(), [], role)).toBe(false);
    expect(canOverseerDeleteTask(mine(), null, OVERSEER_ROLE, [])).toBe(false);
    expect(canOverseerDeleteTask(null, ME, OVERSEER_ROLE, [])).toBe(false);
  });
});

describe("the existing tier is untouched", () => {
  it("canDeleteTask is still executive_director / app_manager only, so an overseer never gets the broad button", () => {
    expect(canDeleteTask("executive_director")).toBe(true);
    expect(canDeleteTask("app_manager")).toBe(true);
    for (const r of ["home_overseer", "home_director", "compliance_manager", "caregiver", null]) expect(canDeleteTask(r)).toBe(false);
  });
  it("Tasks.jsx ORs the two rules, keeps the legal / recurring exclusions, and waits for the thread", () => {
    expect(TASKS_PAGE).toMatch(/import \{ canOverseerDeleteTask \} from "@\/lib\/overseerTaskDelete";/);
    const m = TASKS_PAGE.match(/const mayDelete =\s*([\s\S]*?);\n/);
    expect(m).toBeTruthy();
    expect(m[1]).toMatch(/!legal/);
    expect(m[1]).toMatch(/!isRecurringTask\(task\)/);
    expect(m[1]).toMatch(/canDeleteTask\(functionalRole\)/);
    expect(m[1]).toMatch(/canOverseerDeleteTask\(task, currentUser\?\.id, functionalRole, isLoading \? null : thread\.comments\)/);
    expect(TASKS_PAGE).toMatch(/const mayReopen = !legal && canReopenTask\(task, functionalRole\)/);   // reopen did not widen to overseers: canReopenTask is executive tier + home_director only (permissions.tasks.test.js)
  });
});

describe("the client rule and the migration say the same thing", () => {
  const fn = MIGRATION.slice(MIGRATION.indexOf("create or replace function public.overseer_can_delete_task"), MIGRATION.indexOf("revoke all on function public.overseer_can_delete_task"));
  it("the SQL function carries every condition the client reads", () => {
    for (const piece of [
      "t.created_by_user_id = auth.uid()", "t.assigned_by = auth.uid()",
      "(t.task_type is null or t.task_type = 'task')", "t.source = 'manual'", "t.source_entity_type is null", "t.source_entity_id is null",
      "t.assigned_to = auth.uid()", "t.assigned_to is not null", "t.status = 'pending'",
      "t.submitted_at is null", "t.first_submitted_at is null", "t.reviewed_at is null", "t.closed_at is null",
      "coalesce(t.rework_count, 0) = 0", "c.author_id is distinct from auth.uid()",
    ]) expect(fn, piece).toContain(piece);
  });
  it("the SQL does NOT read the things the owner said do not count as touched", () => {
    for (const col of ["acknowledged_at", "acknowledged_by", "snoozed_until", "task_event"]) expect(fn).not.toContain(col);
  });
  it("it reads the real auth.uid(), never the attribution mapping", () => {
    expect(fn).not.toContain("effective_actor_uuid");
  });
  it("the stamp is set by a BEFORE INSERT trigger and frozen by a BEFORE UPDATE trigger, and the insert policy is not touched", () => {
    expect(MIGRATION).toMatch(/create trigger trg_task_stamp_created_by before insert on public\.task/);
    expect(MIGRATION).toMatch(/create trigger trg_task_created_by_immutable before update of created_by_user_id on public\.task/);
    expect(MIGRATION).not.toMatch(/(alter|create|drop) policy task_insert/i);
    expect(MIGRATION).not.toMatch(/(alter|create|drop) policy task_(select|update)/i);
  });
  it("the rule cannot be edited around: update guards on task and task_comment (task_update policy stays open)", () => {
    const g = MIGRATION.slice(MIGRATION.indexOf("create or replace function public.task_overseer_delete_state_guard"));
    for (const piece of [
      "old.created_by_user_id is distinct from auth.uid()", "overseer_lock_applies()",
      "new.assigned_to = auth.uid() and old.assigned_to is distinct from auth.uid()",
      "new.task_type is distinct from old.task_type", "new.source is distinct from old.source",
      "new.source_entity_type is distinct from old.source_entity_type", "new.source_entity_id is distinct from old.source_entity_id",
      "old.submitted_at is not null and new.submitted_at is null", "old.first_submitted_at is not null and new.first_submitted_at is null",
      "old.reviewed_at is not null and new.reviewed_at is null", "old.closed_at is not null and new.closed_at is null",
      "coalesce(new.rework_count, 0) < coalesce(old.rework_count, 0)", "new.author_id is distinct from old.author_id",
      "create trigger trg_task_overseer_delete_state_guard before update on public.task",
      "create trigger trg_task_comment_overseer_author_guard before update on public.task_comment",
    ]) expect(g, piece).toContain(piece);
    expect(MIGRATION).not.toMatch(/(alter|create|drop) policy task_update/i);
  });
  it("no billing, payer or money object is mentioned outside comments", () => {
    const code = MIGRATION.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/accounting_|billing_|payer_alias|invoice|contractor_payment|check_register/i);
  });
  it("it is stamped after #1422 (20261207002800) and after the live ledger max seen when written (20261204018000)", () => {
    const name = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.includes("overseer_task_delete_rule"));
    const version = name.slice(0, 14);
    expect(version > "20261207002800").toBe(true);
    expect(version > "20261204018000").toBe(true);
  });
  it("the helpers agree with the rule", () => {
    expect(isPlainHandMadeTask(mine())).toBe(true);
    expect(isUntouchedTask(forOther(), ME, [])).toBe(true);
    expect(isUntouchedTask(forOther(), ME, null)).toBe(false);
  });
});
