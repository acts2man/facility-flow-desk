import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The approval-request alert is written by the database so an Administrator Overseer (whose screen cannot read functional_assignment)
// still alerts the executives. These tests pin the toast wording, the browser wrapper, the migration's safety properties and that
// the SQL copy of the category labels cannot drift from the screen's list.

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));

import { approvalNotifyOutcome, APPROVAL_CATEGORIES, approvalCategoryLabel } from "@/lib/taskApprovals";
import { notifyExecutivesOfApproval } from "@/lib/approvalNotifyApi";

const MIG_DIR = join(process.cwd(), "supabase", "migrations");
const MIG_FILE = readdirSync(MIG_DIR).find((f) => f.endsWith("_approval_request_notify_executives.sql"));
const MIG_RAW = readFileSync(join(MIG_DIR, MIG_FILE), "utf8");
const MIG = MIG_RAW.replace(/^--.*$/gm, ""); // code only: comments may say "anon" or "PUBLIC" in prose
const ROLLBACK = readFileSync(
  join(process.cwd(), "supabase", "rollbacks", `${MIG_FILE.slice(0, 14)}_rollback_approval_request_notify_executives.sql`),
  "utf8",
);
const TASKS = readFileSync(join(process.cwd(), "src", "pages", "Tasks.jsx"), "utf8");

describe("approvalNotifyOutcome — the toast only claims what happened", () => {
  it("says the alert did NOT go out when the notify step failed", () => {
    const t = approvalNotifyOutcome({ execCount: 0, notifyFailed: true });
    expect(t.title).toMatch(/NOT alerted/);
    expect(t.variant).toBe("destructive");
  });
  it("says no one was left to alert when the server found nobody (and does not blame app_manager)", () => {
    const t = approvalNotifyOutcome({ execCount: 0, notifyFailed: false });
    expect(t.title).toMatch(/no one to alert/);
    expect(t.description).not.toMatch(/app_manager/);
    expect(t.variant).toBe("destructive");
  });
  it("names the approver when one was chosen", () => {
    const t = approvalNotifyOutcome({ execCount: 1, targetedName: "Pat" });
    expect(t.description).toContain("Pat was notified");
    expect(t.variant).toBeUndefined();
  });
  it("counts executives, singular and plural", () => {
    expect(approvalNotifyOutcome({ execCount: 1 }).description).toMatch(/^1 executive notified/);
    expect(approvalNotifyOutcome({ execCount: 3 }).description).toMatch(/^3 executives notified/);
  });
  it("never uses the retired 'nobody notified' wording for an approval", () => {
    for (const a of [{ execCount: 0 }, { execCount: 0, notifyFailed: true }, { execCount: 2 }]) {
      expect(approvalNotifyOutcome(a).title).not.toMatch(/nobody notified/i);
    }
  });
});

describe("notifyExecutivesOfApproval — browser wrapper", () => {
  beforeEach(() => rpc.mockReset());
  it("maps the server answer and calls the one function with the task id only", async () => {
    rpc.mockResolvedValue({ data: { ok: true, targeted: false, recipient_count: 3, new_recipient_ids: ["a", "b", "c"] }, error: null });
    const r = await notifyExecutivesOfApproval("task-1");
    expect(rpc).toHaveBeenCalledWith("task_approval_notify_executives", { p_task_id: "task-1" });
    expect(r).toEqual({ ok: true, recipientCount: 3, newRecipientIds: ["a", "b", "c"], targeted: false });
  });
  it("returns ok:false (never throws) on an error, a thrown call and an odd answer", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    expect(await notifyExecutivesOfApproval("t")).toEqual({ ok: false, error: "boom" });
    rpc.mockRejectedValueOnce(new Error("offline"));
    expect(await notifyExecutivesOfApproval("t")).toEqual({ ok: false, error: "offline" });
    rpc.mockResolvedValueOnce({ data: { ok: false }, error: null });
    expect((await notifyExecutivesOfApproval("t")).ok).toBe(false);
  });
});

describe("migration — safety properties", () => {
  it("is SECURITY DEFINER with a fixed search_path", () => {
    expect(MIG).toMatch(/security definer/i);
    expect(MIG).toMatch(/set search_path = public, pg_temp/);
  });
  it("revokes PUBLIC and anon and grants only authenticated", () => {
    expect(MIG).toMatch(/revoke all on function public\.task_approval_notify_executives\(uuid\) from public, anon;/);
    expect(MIG).toMatch(/grant execute on function public\.task_approval_notify_executives\(uuid\) to authenticated;/);
    expect(MIG).not.toMatch(/\bto (anon|public)\b/i);
  });
  it("answers only for the request's own requester, pending, under 30 minutes, and never an extension approval", () => {
    expect(MIG).toMatch(/assigned_by is distinct from v_uid/);
    expect(MIG).toMatch(/status is distinct from 'pending'/);
    expect(MIG).toMatch(/interval '30 minutes'/);
    expect(MIG).toMatch(/approval_category is not distinct from 'task_extension'/);
    expect(MIG).toMatch(/task_type is distinct from 'approval_request'/);
  });
  it("returns ids and counts only: the result object has exactly four keys and no email column is selected", () => {
    const from = MIG.indexOf("return jsonb_build_object(");
    const build = MIG.slice(from, MIG.indexOf(";", from));
    const keys = [...build.matchAll(/'([a-z_]+)',/g)].map((m) => m[1]);
    expect(keys).toEqual(["ok", "targeted", "recipient_count", "new_recipient_ids"]);
    expect(build).not.toMatch(/email/i);
    // the email is only ever used to JOIN user_profile to functional_assignment, never returned, stored in an alert or put in a variable
    const insertAt = MIG.indexOf("insert into public.system_alert");
    expect(MIG.slice(insertAt, MIG.indexOf("on conflict", insertAt))).not.toMatch(/email/i);
    expect(MIG).not.toMatch(/v_\w*email/i);
  });
  it("uses the same routing tier as the screen: executive_director only (app_manager is not in it)", () => {
    expect(MIG).toMatch(/lower\(btrim\(fa\.assigned_role\)\) = 'executive_director'/);
    expect(MIG).toMatch(/in \('executive_director', 'home_director'\)/); // named approver only, like NAMED_APPROVER_ROLES
    const tier = MIG.slice(MIG.indexOf("else\n    v_all := array("), MIG.indexOf("end if;\n\n  v_amount"));
    expect(tier).not.toMatch(/app_manager|home_director/);
  });
  it("never recreates a settled alert: idempotent on the open context_key, writes only system_alert, sends nothing", () => {
    expect(MIG).toMatch(/on conflict \(context_key\) where resolved_at is null do nothing/);
    expect(MIG.match(/insert into public\./g)).toEqual(["insert into public."]);
    expect(MIG).toMatch(/insert into public\.system_alert/);
    expect(MIG).not.toMatch(/communication_|net\.http|crmSendMessage|update public\.|delete from/i);
  });
  it("stamp is in the lane, and the rollback only drops the function", () => {
    expect(Number(MIG_FILE.slice(0, 14))).toBeGreaterThanOrEqual(20261212190000);
    expect(ROLLBACK.replace(/--.*$/gm, "").trim()).toBe("drop function if exists public.task_approval_notify_executives(uuid);");
  });
  it("its category labels equal the screen's list (no drift)", () => {
    // The NEWEST migration that redefines the function carries the current label list.
    const latest = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql")).sort()
      .filter((f) => readFileSync(join(MIG_DIR, f), "utf8").includes("create or replace function public.task_approval_notify_executives")).pop();
    const LATEST = readFileSync(join(MIG_DIR, latest), "utf8").replace(/^--.*$/gm, "");
    const fn = LATEST.slice(LATEST.indexOf("create or replace function public.task_approval_notify_executives"));
    const sqlPairs = [...fn.slice(0, fn.indexOf("$$;")).matchAll(/when '([a-z_]+)' then '([^']+)'/g)].map((m) => [m[1], m[2]]);
    const jsPairs = APPROVAL_CATEGORIES.map((c) => [c.value, approvalCategoryLabel(c.value)]);
    expect(sqlPairs.sort()).toEqual(jsPairs.sort());
  });
});

describe("Tasks.jsx — wiring", () => {
  it("asks the server first, emails only newly alerted people, and builds the toast from one helper", () => {
    expect(TASKS).toMatch(/await notifyExecutivesOfApproval\(created\.id\)/);
    expect(TASKS).toMatch(/for \(const id of server\.newRecipientIds\)/);
    expect(TASKS).toMatch(/approvalNotifyOutcome\(/);
  });
  it("the old red 'Approval request saved — nobody notified' toast is gone", () => {
    expect(TASKS).not.toContain("Approval request saved — nobody notified");
  });
  it("names the chosen approver in the toast only when the server says that person was alerted", () => {
    expect(TASKS).toMatch(/namedWasAlerted = server\.targeted/);
    expect(TASKS).toMatch(/targetedApproverId && namedWasAlerted \? nameFor\(targetedApproverId\)/);
  });
  it("the screen's own list is only the fallback when the server call fails", () => {
    const i = TASKS.indexOf("await notifyExecutivesOfApproval(created.id)");
    const j = TASKS.indexOf("approvalRecipients({", i);
    const elseAt = TASKS.indexOf("} else {", i);
    expect(j).toBeGreaterThan(elseAt);
  });
});
