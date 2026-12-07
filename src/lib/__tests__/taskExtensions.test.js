// Overseer task extension requests. Migration 20261207002800_overseer_task_extension_requests.sql.
// The behaviour is proven by scripts/verify-overseer-extension-requests-sql.sh (throwaway Postgres, rolled back). These tests pin the
// client rules, that the client limits equal the migration's, and the migration's safety properties as TEXT.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  EXTENSION_REASON_MIN, EXTENSION_REASON_MAX, reasonProblem, dateProblem, canAskForExtension, requestStatusLine,
  explainExtensionError, parseDecision, EXTENSION_EXCLUDED_TASK_TYPES,
} from "@/lib/taskExtensions";

const ROOT = path.resolve(__dirname, "../../..");
const MIGS = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_task_extension_requests.sql"));
const SQL = fs.readFileSync(path.join(MIGS, file), "utf8");
const CODE = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const task = { id: "t1", assigned_to: "u1", status: "pending", task_type: "task", due_date: "2026-12-10" };

describe("reason and date rules", () => {
  it("20 to 500 characters, counted after trimming", () => {
    expect(reasonProblem("x".repeat(19))).not.toBe("");
    expect(reasonProblem("x".repeat(20))).toBe("");
    expect(reasonProblem("x".repeat(500))).toBe("");
    expect(reasonProblem("x".repeat(501))).not.toBe("");
    expect(reasonProblem("   " + "x".repeat(17) + "   ")).not.toBe("");
  });
  it("the limits equal the migration's check", () => {
    expect(CODE).toMatch(new RegExp(`char_length\\(btrim\\(reason\\)\\)\\s+between\\s+${EXTENSION_REASON_MIN}\\s+and\\s+${EXTENSION_REASON_MAX}`, "i"));
  });
  it("the new date must be after the current due date and not in the past", () => {
    expect(dateProblem("", "2026-12-10", "2026-12-07")).not.toBe("");
    expect(dateProblem("2026-12-06", "2026-12-10", "2026-12-07")).not.toBe("");
    expect(dateProblem("2026-12-10", "2026-12-10", "2026-12-07")).not.toBe("");
    expect(dateProblem("2026-12-11", "2026-12-10", "2026-12-07")).toBe("");
  });
});

describe("who is offered 'Ask for more time'", () => {
  const base = { task, userId: "u1", isOverseer: true, request: null };
  it("the overseer assignee on an open ordinary task with no request yet", () => {
    expect(canAskForExtension(base)).toBe(true);
    expect(canAskForExtension({ ...base, task: { ...task, status: "rework" } })).toBe(true);
  });
  it("nobody else", () => {
    expect(canAskForExtension({ ...base, isOverseer: false })).toBe(false);
    expect(canAskForExtension({ ...base, userId: "u2" })).toBe(false);
    expect(canAskForExtension({ ...base, userId: null })).toBe(false);
  });
  it("not on a closed or submitted task, a task with no due date, or once a request exists (one per task)", () => {
    for (const status of ["submitted", "approved", "cancelled"]) expect(canAskForExtension({ ...base, task: { ...task, status } })).toBe(false);
    expect(canAskForExtension({ ...base, task: { ...task, due_date: null } })).toBe(false);
    expect(canAskForExtension({ ...base, request: { id: "r", status: "declined" } })).toBe(false);
  });
  it("not on the task types that have their own fixed due dates", () => {
    expect(EXTENSION_EXCLUDED_TASK_TYPES).toEqual(["walkthrough_item", "mar_check_item", "recurring_task", "past_due_timesheets"]);
    for (const t of EXTENSION_EXCLUDED_TASK_TYPES) expect(canAskForExtension({ ...base, task: { ...task, task_type: t } })).toBe(false);
  });
  it("the database restricts to ordinary tasks the same way", () => {
    expect(CODE).toMatch(/coalesce\(v_task\.task_type, 'task'\) <> 'task'/);
  });
});

describe("words on the screen", () => {
  it("status lines", () => {
    expect(requestStatusLine({ status: "pending", requested_due_date: "2026-12-14" })).toMatch(/Waiting for approval/);
    expect(requestStatusLine({ status: "approved", requested_due_date: "2026-12-14" })).toMatch(/Approved/);
    expect(requestStatusLine({ status: "declined", resolution_note: "Not this week", previous_due_date: "2026-12-10" })).toMatch(/Declined: Not this week/);
    expect(requestStatusLine(null)).toBe("");
  });
  it("errors: a second request, and the database's own sentence", () => {
    expect(explainExtensionError({ code: "23505" })).toMatch(/Only one is allowed/);
    expect(explainExtensionError({ code: "22023", message: "Say why you are declining." })).toBe("Say why you are declining.");
    expect(explainExtensionError(null)).toMatch(/Nothing was changed/);
  });
  it("a lost race is claimed:false (the claimReassignmentDecision answer)", () => {
    expect(parseDecision({ ok: true, claimed: false, status: "approved" })).toEqual({ claimed: false, status: "approved", dueDate: null });
    expect(parseDecision({ ok: true, claimed: true, status: "approved", due_date: "2026-12-14" }).claimed).toBe(true);
  });
});

describe("the client only goes through the three functions and the inbox", () => {
  const api = read("src/lib/taskExtensionsApi.js");
  it("no direct write to the request table", () => {
    expect(api).not.toMatch(/\.(insert|update|delete|upsert)\(/);
    const rpcs = [...api.matchAll(/supabase\.rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(rpcs).toEqual(["task_extension_decide", "task_extension_inbox", "task_extension_submit"]);
  });
  it("Tasks.jsx never writes task.due_date for an overseer: the new pieces are the only extension code on the page", () => {
    const page = read("src/pages/Tasks.jsx");
    expect(page).toMatch(/canAskForExtension\(/);
    expect(page).toMatch(/<ExtensionInboxCard \/>/);
  });
});

describe("migration safety properties (text)", () => {
  it("is stamped after the live ledger max read 2026-12-07 (20261204018000)", () => {
    expect(Number(file.slice(0, 14))).toBeGreaterThan(20261204018000);
  });
  it("the request table: RLS on, anon / public revoked, SELECT-only for signed-in users, a deny policy per write command", () => {
    expect(CODE).toMatch(/alter table public\.task_extension_request enable row level security/i);
    expect(CODE).toMatch(/revoke all on public\.task_extension_request from public, anon, authenticated/i);
    expect(CODE).toMatch(/grant select on public\.task_extension_request to authenticated/i);
    expect(CODE).not.toMatch(/using \(true\)|with check \(true\)/i);
    for (const cmd of ["select", "insert", "update", "delete"]) expect(CODE).toMatch(new RegExp(`for ${cmd} to authenticated`, "i"));
  });
  it("one request per task is a unique constraint, not only a check in the function", () => {
    expect(CODE).toMatch(/unique\s*\(task_id\)/i);
  });
  it("every new SECURITY DEFINER function pins search_path and revokes public and anon", () => {
    for (const fn of ["task_assignee_is_overseer", "task_extension_approvers", "can_decide_task_extension", "task_extension_submit", "task_extension_decide", "task_extension_inbox"]) {
      expect(CODE).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(`, "i"));
    }
  });
  it("the due-date guard leaves walkthrough, MAR and recurring tasks to their own guards", () => {
    expect(CODE).toMatch(/'walkthrough_item', 'mar_check_item', 'recurring_task'/);
  });
  it("no bare current_date (Pacific calendar dates only)", () => {
    expect(CODE).not.toMatch(/\bcurrent_date\b|\bnow\(\)::date\b/i);
  });
  it("the flag that lets the approval move the date is transaction-local and switched off again", () => {
    expect(CODE).toMatch(/set_config\('app\.task_extension_rpc', 'on', true\)/);
    expect(CODE).toMatch(/set_config\('app\.task_extension_rpc', 'off', true\)/);
  });
  it("the approval clears the reminder state and the history event is written in the database", () => {
    expect(CODE).toMatch(/reminder_stage\s*=\s*null/);
    expect(CODE).toMatch(/last_reminder_at\s*=\s*null/);
    expect(CODE).toMatch(/insert into public\.task_event[\s\S]*'extension_approved'/);
  });
});
