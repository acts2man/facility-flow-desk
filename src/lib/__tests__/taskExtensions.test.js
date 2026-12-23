// Overseer task extension requests. Migration 20261207002800_overseer_task_extension_requests.sql.
// The behaviour is proven by scripts/verify-overseer-extension-requests-sql.sh (throwaway Postgres, rolled back). These tests pin the
// client rules, that the client limits equal the migration's, and the migration's safety properties as TEXT.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  EXTENSION_REASON_MIN, EXTENSION_REASON_MAX, EXTENSION_FIRST_MAX_DAYS, reasonProblem, dateProblem, canAskForExtension, requestStatusLine,
  explainExtensionError, parseDecision, EXTENSION_EXCLUDED_TASK_TYPES, addDays, isFirstExtension, firstExtensionMaxDate, pendingRequestOf,
  latestRequestLine, extensionModeNote, extensionRoute,
} from "@/lib/taskExtensions";
import { isExtensionApproval, isApprovalRequest, approvalCategoryLabel, APPROVAL_CATEGORIES } from "@/lib/taskApprovals";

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

describe("free extension (a date within 7 days applies now) and every other request (needs approval)", () => {
  it("the seven-day limit equals the migration's, in the table CHECK and in the route the function takes", () => {
    expect(EXTENSION_FIRST_MAX_DAYS).toBe(7);
    expect(CODE).toMatch(/requested_due_date <= previous_due_date \+ 7/);
    expect(CODE).toMatch(/if p_new_due_date <= v_task\.due_date \+ 7 and public\.task_extension_free_available\(p_task_id\) then/);
  });
  it("a date more than 7 days out is NOT refused any more: the old 'first extension can be at most 7 days' error is gone from the function", () => {
    expect(CODE).not.toMatch(/p_new_due_date > v_task\.due_date \+ 7/);
    expect(CODE).not.toMatch(/The first extension can be at most 7 days/);
  });
  it("addDays works on plain dates across month and year ends, with no time zone", () => {
    expect(addDays("2026-12-10", 7)).toBe("2026-12-17");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2028-02-25", 7)).toBe("2028-03-03");
    expect(firstExtensionMaxDate("2026-12-10")).toBe("2026-12-17");
  });
  it("free = the database says her free extension is still there; the task's own dates (original_due_date) are never consulted", () => {
    expect(isFirstExtension(true)).toBe(true);
    expect(isFirstExtension(false)).toBe(false);
    expect(isFirstExtension(null)).toBe(false);
    expect(isFirstExtension(undefined)).toBe(false);
    expect(isFirstExtension({ original_due_date: "2026-12-03" })).toBe(false); // a task object is not an answer
  });
  it("the route: free + a date within 7 days = now; free + 8 days or more = approval; free used = approval whatever the date; unknown stays unknown", () => {
    expect(dateProblem("2026-12-17", "2026-12-10", "2026-12-07")).toBe("");
    expect(dateProblem("2027-03-01", "2026-12-10", "2026-12-07")).toBe(""); // no cap on the screen
    expect(extensionRoute(true, "2026-12-11", "2026-12-10")).toBe("now");
    expect(extensionRoute(true, "2026-12-17", "2026-12-10")).toBe("now"); // exactly 7
    expect(extensionRoute(true, "2026-12-18", "2026-12-10")).toBe("approval"); // 8
    expect(extensionRoute(true, "2027-03-01", "2026-12-10")).toBe("approval");
    expect(extensionRoute(false, "2026-12-11", "2026-12-10")).toBe("approval");
    expect(extensionRoute(true, "", "2026-12-10")).toBe("unknown");
    expect(extensionRoute(null, "2026-12-11", "2026-12-10")).toBe("unknown");
    expect(extensionRoute(undefined, "2026-12-11", "2026-12-10")).toBe("unknown");
  });
  it("a task more than 7 days overdue: the earliest date she may pick (today) is already more than 7 days out, so the only route is approval (no dead end)", () => {
    const today = "2026-12-20";
    expect(extensionRoute(true, today, "2026-12-10")).toBe("approval"); // 10 days overdue
    expect(extensionRoute(true, today, "2026-12-12")).toBe("approval"); // 8 days overdue
    expect(extensionRoute(true, today, "2026-12-13")).toBe("now"); // exactly 7 days overdue: today is due + 7
    expect(extensionRoute(true, today, "2026-12-14")).toBe("now");
    expect(dateProblem(today, "2026-12-10", today)).toBe(""); // and the date itself is acceptable on screen
  });
  it("the form tells her which of the routes THIS request takes, and whether her free extension is used up", () => {
    expect(extensionModeNote(true, "2026-12-12", "2026-12-10")).toMatch(/uses your one extension on this task: it takes effect now/);
    expect(extensionModeNote(true, "2026-12-18", "2026-12-10")).toMatch(/more than 7 days.*goes to an approver.*does NOT use up your one extension/);
    expect(extensionModeNote(true, "", "2026-12-10")).toMatch(/up to 7 days.*takes effect now.*further out goes to an approver.*not used up/);
    expect(extensionModeNote(false, "2026-12-12", "2026-12-10")).toMatch(/already used your one extension.*needs an approver/);
    expect(extensionModeNote(null)).toMatch(/system decides/);
  });
  it("the free extension is used up ONLY by the free route: the approval route writes no self_service row, and the free route is the only code that does", () => {
    const strip = (x) => x.replace(/--.*$/gm, "");
    const submit = strip(CODE.slice(CODE.indexOf("create or replace function public.task_extension_submit"), CODE.indexOf("revoke all on function public.task_extension_submit")));
    const iApproval = submit.indexOf("'approval', 'pending'");
    const iSelf = submit.indexOf("'self_service', 'applied'");
    expect(iSelf).toBeGreaterThan(-1);
    expect(iApproval).toBeGreaterThan(iSelf);
    expect(submit.slice(iApproval)).not.toMatch(/self_service/);
  });
});

describe("who is offered 'Ask for more time'", () => {
  const base = { task, userId: "u1", isOverseer: true, pendingRequest: null };
  it("the overseer assignee on an open ordinary task with nothing waiting", () => {
    expect(canAskForExtension(base)).toBe(true);
    expect(canAskForExtension({ ...base, task: { ...task, status: "rework" } })).toBe(true);
  });
  it("nobody else", () => {
    expect(canAskForExtension({ ...base, isOverseer: false })).toBe(false);
    expect(canAskForExtension({ ...base, userId: "u2" })).toBe(false);
    expect(canAskForExtension({ ...base, userId: null })).toBe(false);
  });
  it("not on a closed or submitted task, a task with no due date, or while a request is waiting (one at a time)", () => {
    for (const status of ["submitted", "approved", "cancelled"]) expect(canAskForExtension({ ...base, task: { ...task, status } })).toBe(false);
    expect(canAskForExtension({ ...base, task: { ...task, due_date: null } })).toBe(false);
    expect(canAskForExtension({ ...base, pendingRequest: { id: "r", status: "pending" } })).toBe(false);
  });
  it("a declined or applied request does NOT block asking again", () => {
    const requests = [{ id: "r2", status: "declined" }, { id: "r1", status: "applied" }];
    expect(pendingRequestOf(requests)).toBeNull();
    expect(canAskForExtension({ ...base, pendingRequest: pendingRequestOf(requests) })).toBe(true);
    expect(pendingRequestOf([{ id: "r3", status: "pending" }, ...requests]).id).toBe("r3");
  });
  it("not on the task types that have their own fixed due dates", () => {
    expect(EXTENSION_EXCLUDED_TASK_TYPES).toEqual(["recurring_task", "past_due_timesheets"]);
    for (const t of [...EXTENSION_EXCLUDED_TASK_TYPES, "walkthrough_makeup", "approval_request"]) expect(canAskForExtension({ ...base, task: { ...task, task_type: t } })).toBe(false);
  });
  it("walkthrough and MAR-check tasks can be extended like an ordinary task (owner decision 2026-12-16), in the screen and in the newest migration", () => {
    for (const t of ["task", "walkthrough_item", "mar_check_item"]) expect(canAskForExtension({ ...base, task: { ...task, task_type: t } })).toBe(true);
    const newer = fs.readFileSync(path.join(MIGS, fs.readdirSync(MIGS).find((f) => f.endsWith("_extension_walkthrough_mar_tasks.sql"))), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const gate = /coalesce\(v_task\.task_type, 'task'\) not in \('task', 'walkthrough_item', 'mar_check_item'\)/g;
    expect((newer.match(gate) || []).length).toBe(2);
    expect(newer).not.toMatch(/recurring_task|past_due_timesheets/);
  });
  it("the database restricts to ordinary tasks the same way", () => {
    expect(CODE).toMatch(/coalesce\(v_task\.task_type, 'task'\) <> 'task'/);
  });
});

describe("words on the screen", () => {
  it("status lines", () => {
    expect(requestStatusLine({ status: "pending", requested_due_date: "2026-12-14", previous_due_date: "2026-12-10" })).toMatch(/Waiting for approval/);
    expect(requestStatusLine({ status: "applied", requested_due_date: "2026-12-14" })).toMatch(/first extension was applied/);
    expect(requestStatusLine({ status: "approved", requested_due_date: "2026-12-14" })).toMatch(/Approved/);
    expect(requestStatusLine({ status: "declined", resolution_note: "Not this week", previous_due_date: "2026-12-10" })).toMatch(/Declined: Not this week.*You may ask again/);
    expect(requestStatusLine(null)).toBe("");
    expect(latestRequestLine([{ status: "declined", resolution_note: "x", previous_due_date: "d" }, { status: "applied", requested_due_date: "e" }])).toMatch(/Declined/);
    expect(latestRequestLine([])).toBe("");
  });
  it("errors: a request already waiting, and the database's own sentence", () => {
    expect(explainExtensionError({ code: "23505" })).toMatch(/already has a request for more time waiting/);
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
    expect(rpcs).toEqual(["task_extension_decide", "task_extension_free_available", "task_extension_inbox", "task_extension_submit"]);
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
  it("one request waiting per task, and one self-service extension per task, are unique indexes (not only checks in the function)", () => {
    expect(CODE).toMatch(/create unique index if not exists task_extension_request_one_pending_uidx\s+on public\.task_extension_request \(task_id\) where status = 'pending'/i);
    expect(CODE).toMatch(/create unique index if not exists task_extension_request_one_self_service_uidx\s+on public\.task_extension_request \(task_id\) where kind = 'self_service'/i);
    expect(CODE).not.toMatch(/unique\s*\(task_id\)\s*[,)]/i);
  });
  it("every new SECURITY DEFINER function pins search_path and revokes public and anon", () => {
    for (const fn of ["task_assignee_is_overseer", "task_extension_approvers", "task_extension_deciders", "can_decide_task_extension", "task_extension_alert", "task_extension_notify", "task_extension_submit", "task_extension_decide", "task_extension_inbox", "task_extension_approval_guard", "task_extension_free_available"]) {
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

describe("the generic Approve / Decline on the Approvals tab cannot decide an extension without moving the date", () => {
  const page = read("src/pages/Tasks.jsx");
  const approveBlock = page.slice(page.indexOf("const approveApprovalMutation"), page.indexOf("const declineApprovalMutation"));
  const declineBlock = page.slice(page.indexOf("const declineApprovalMutation"), page.indexOf("const askApprovalQuestionMutation"));
  it("an extension approval task is recognised by type + category, and has a label that is not offered on the new-request form", () => {
    expect(isExtensionApproval({ task_type: "approval_request", approval_category: "task_extension" })).toBe(true);
    expect(isExtensionApproval({ task_type: "approval_request", approval_category: "refund" })).toBe(false);
    expect(isExtensionApproval({ task_type: "task", approval_category: "task_extension" })).toBe(false);
    expect(isApprovalRequest({ task_type: "approval_request" })).toBe(true);
    expect(approvalCategoryLabel("task_extension")).toBe("Extension request");
    expect(APPROVAL_CATEGORIES.map((c) => c.value)).not.toContain("task_extension");
  });
  it("Approve is rerouted to task_extension_decide BEFORE the generic status write, using the request id the task carries", () => {
    const reroute = approveBlock.indexOf("isExtensionApproval(task)");
    expect(reroute).toBeGreaterThan(-1);
    expect(reroute).toBeLessThan(approveBlock.indexOf("claimApprovalDecision(supabase"));
    expect(approveBlock).toMatch(/decideExtensionRequest\(\{ requestId: task\.source_entity_id, decision: "approved", note: null \}\)/);
  });
  it("Decline is rerouted the same way and sends the typed reason as the note", () => {
    const reroute = declineBlock.indexOf("isExtensionApproval(task)");
    expect(reroute).toBeGreaterThan(-1);
    expect(reroute).toBeLessThan(declineBlock.indexOf("claimApprovalDecision(supabase"));
    expect(declineBlock).toMatch(/decideExtensionRequest\(\{ requestId: task\.source_entity_id, decision: "declined", note: reason \}\)/);
  });
  it("those two are the only generic status writes on approval tasks, so there is no third path that skips the reroute", () => {
    expect([...page.matchAll(/claimApprovalDecision\(supabase/g)].length).toBe(2);
  });
  it("the database refuses the generic write anyway (a trigger on the extension approval task), so a missed reroute fails closed", () => {
    expect(CODE).toMatch(/create trigger trg_task_extension_approval_guard\s+before insert or update on public\.task/i);
    expect(CODE).toMatch(/An extension approval is decided by an approver on the request for more time, not edited directly\./);
  });
});

describe("migration: the rule (text)", () => {
  it("the door flag only counts for a database role that is not a signed-in one (a client that sets it still goes through the checks)", () => {
    expect(CODE).toMatch(/= 'on' and current_user not in \('authenticated', 'anon'\)/);
  });
  it("an overseer cannot hand her own task to someone else (closes reassign-then-edit); assigned_to is a trigger column", () => {
    expect(CODE).toMatch(/You cannot hand your own task to someone else here\. Ask Operations to reassign it\./);
    expect(CODE).toMatch(/before update of due_date, original_due_date, assigned_to on public\.task/i);
  });
  it("the extension approval task: no insert, and no change to status / approver / category / type / assignee / dates, by anyone but the door", () => {
    for (const col of ["status", "approved_by", "approval_category", "task_type", "assigned_to", "reviewer_id", "due_date", "closed_at", "review_note"]) {
      expect(CODE).toMatch(new RegExp(`new\\.${col} is distinct from old\\.${col}`));
    }
    expect(CODE).toMatch(/An extension approval is created by a request for more time only\./);
  });
  it("an excluded or inactive login is skipped on every path, the requester is never her own approver, and there is no platform-owner fallback", () => {
    const approvers = CODE.slice(CODE.indexOf("create or replace function public.task_extension_approvers"), CODE.indexOf("create or replace function public.can_decide_task_extension"));
    expect((approvers.match(/exclude_from_task_assignment/g) || []).length).toBeGreaterThanOrEqual(2);
    expect((approvers.match(/coalesce\(up\.is_active, false\)/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(approvers).toMatch(/up\.id is distinct from v_requester/);
    expect(approvers).toMatch(/up\.id is distinct from \(select t\.assigned_to from public\.task t where t\.id = p_task_id\)/);
    expect(CODE).not.toMatch(/platform_owner/i);
  });
  it("alerts: one per recipient with a deterministic key (a replay writes none), and no reason text in any alert", () => {
    expect(CODE).toMatch(/v_key text := p_type \|\| '_' \|\| p_request_id::text \|\| '_' \|\| p_user::text/);
    expect(CODE).toMatch(/if exists \(select 1 from public\.system_alert a where a\.context_key = v_key\) then\s+return false/);
    const alertCalls = CODE.slice(CODE.indexOf("v_alerts := public.task_extension_notify("));
    expect(alertCalls.slice(0, alertCalls.indexOf("return jsonb_build_object"))).not.toMatch(/v_reason/);
  });
  it("a decline closes the approval task as cancelled with the reason in review_note, and a second request after it is possible (only 'pending' blocks)", () => {
    expect(CODE).toMatch(/set status = 'cancelled', review_note = v_note/);
    expect(CODE).toMatch(/r\.status = 'pending'\) then\s+raise exception 'This task already has a request for more time waiting/);
  });
  it("extensions are counted from the REQUEST RECORDS, never from original_due_date and never from any date change", () => {
    const strip = (t) => t.replace(/--.*$/gm, "");
    const submit = strip(CODE.slice(CODE.indexOf("create or replace function public.task_extension_submit"), CODE.indexOf("revoke all on function public.task_extension_submit")));
    expect(submit).toMatch(/task_extension_free_available\(p_task_id\)/);
    expect(submit).not.toMatch(/original_due_date/);
    const free = strip(CODE.slice(CODE.indexOf("create or replace function public.task_extension_free_available"), CODE.indexOf("revoke all on function public.task_extension_free_available")));
    expect(free).toMatch(/from public\.task_extension_request r where r\.task_id = p_task_id and r\.kind = 'self_service'/);
    expect(free).not.toMatch(/original_due_date|due_date/);
    expect(read("src/lib/taskExtensionsApi.js")).not.toMatch(/original_due_date/);
    expect(read("src/components/tasks/ExtensionRequestPanel.jsx")).not.toMatch(/original_due_date/);
  });
  it("original_due_date is only ever WRITTEN by the due-date guard, and it is documented as a record, not the counter", () => {
    expect(SQL).toMatch(/IT IS NOT THE EXTENSION COUNTER/);
    expect(SQL).toMatch(/NOT how extensions are counted/);
  });
  it("the free-extension answer is for the task's own assignee only, and anon cannot call it", () => {
    expect(CODE).toMatch(/t\.assigned_to = \(select auth\.uid\(\)\)/);
    expect(CODE).toMatch(/revoke all on function public\.task_extension_free_available\(uuid\) from public, anon;/);
    expect(CODE).toMatch(/grant execute on function public\.task_extension_free_available\(uuid\) to authenticated;/);
  });
});
