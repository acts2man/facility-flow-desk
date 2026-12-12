import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a), storage: { from: () => ({}) } } }));

import * as api from "@/lib/overseerMaintenanceApi";
import * as L from "@/lib/overseerMaintenanceLogic";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261207222000_walkthrough_task_reassign_and_ask.sql"), "utf8");
const code = MIG.replace(/^--.*$/gm, "");

beforeEach(() => rpc.mockReset());

describe("walkthrough task reassign / ask: client", () => {
  it("calls the two functions with the contract argument names", async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await api.reassignRepair("t1", "u1");
    expect(rpc).toHaveBeenLastCalledWith("walkthrough_task_reassign", { p_task_id: "t1", p_new_assignee: "u1" });
    await api.askQuestion("t1", "Which one?");
    expect(rpc).toHaveBeenLastCalledWith("walkthrough_task_ask", { p_task_id: "t1", p_question: "Which one?" });
  });
  it("a refusal comes back as { ok:false, error }", async () => {
    rpc.mockResolvedValue({ data: { ok: false, error: "That repair is already closed." }, error: null });
    expect(await api.reassignRepair("t1", "u1")).toEqual({ ok: false, error: "That repair is already closed." });
  });
  it("reassign candidates: active members only, never the current holder", () => {
    const ms = [{ user_id: "a", active: true }, { user_id: "b", active: false }, { user_id: "c", active: true, is_primary: true }];
    expect(L.reassignCandidates(ms, { assigned_to: "a" }).map((m) => m.user_id)).toEqual(["c"]);
  });
  it("ask is for the holder or leadership; chips follow the question state", () => {
    expect(L.canAskQuestion({ mine: true }, false)).toBe(true);
    expect(L.canAskQuestion({ mine: false }, false)).toBe(false);
    expect(L.canAskQuestion({ mine: false }, true)).toBe(true);
    expect(L.questionChip({ question_state: "waiting" }).label).toBe("Waiting for answer");
    expect(L.questionChip({ question_state: "answered" }).label).toBe("Answered");
    expect(L.questionChip({ question_state: "none" })).toBeNull();
    expect(L.askBlockedReason("hi", false)).toBeTruthy();
    expect(L.askBlockedReason("Which one?", false)).toBeNull();
  });
});

describe("walkthrough task reassign / ask: migration text", () => {
  it("gate, status and target rules are in the reassign function", () => {
    expect(code).toMatch(/not public\.overseer__is_leadership\(\)/);
    expect(code).toMatch(/task_type = 'walkthrough_item'/);
    expect(code).toMatch(/exists \(select 1 from public\.overseer_repair_state where task_id = p_task_id\)/);
    expect(code).toMatch(/t\.status not in \('pending', 'rework'\)/);
    expect(code).toMatch(/m\.active and coalesce\(up\.is_active, false\)/);
    expect(code).toMatch(/'reassigned'/);
  });
  it("ask never updates the task and writes no comment kind other than question", () => {
    const ask = code.slice(code.indexOf("function public.walkthrough_task_ask"), code.indexOf("function public.maintenance_repair_list"));
    expect(ask).not.toMatch(/update public\.task\b/i);
    expect(ask).toMatch(/'question'/);
    expect(ask).toMatch(/'question_asked'/);
  });
  it("grants: public and anon revoked on both definer functions; the walkthrough guard is not redefined", () => {
    for (const sig of ["walkthrough_task_reassign(uuid, uuid)", "walkthrough_task_ask(uuid, text)"]) {
      expect(code).toContain(`revoke all on function public.${sig} from public;`);
      expect(code).toContain(`revoke all on function public.${sig} from anon;`);
    }
    expect(code).not.toMatch(/task_walkthrough_item_guard/);
    expect(code).not.toMatch(/\b(drop|alter) /i);
  });
  it("is newer than the P21 migration and the live ledger max read on 2026-12-07", () => {
    const v = "20261207222000";
    expect(v > "20261207143000").toBe(true);
    expect(v > "20261207055500").toBe(true);
  });
});
