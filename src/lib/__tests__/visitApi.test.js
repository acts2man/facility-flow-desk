// The REAL src/lib/visitApi.js against a fake supabase.rpc. Checks: exact function and argument names from migration
// 20261203165000_walkthrough_visit.sql (PR #1390), the plain sentence for each database code, 42501, a missing function, and that no mock
// can reach production code. Nothing here talks to a database; the migration is not applied live.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rpcMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpcMock.fn(...a) } }));

import {
  visitGet, visitStepsGet, visitStepMark, visitSetOverReason, visitCloseStepTask, visitCloseWalkthroughTask,
  CODE_MESSAGES, NOT_AVAILABLE, NO_ACCESS,
} from "@/lib/visitApi";

const WID = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { rpcMock.fn = vi.fn(); });
const answer = (data, error = null) => { rpcMock.fn.mockResolvedValue({ data, error }); };

describe("function and argument names (migration 20261203165000)", () => {
  it("visit_get(p_walkthrough_id)", async () => {
    answer({ ok: true, practice: false, visit: { id: "v1" } });
    const r = await visitGet({ walkthroughId: WID });
    expect(rpcMock.fn).toHaveBeenCalledTimes(1);
    expect(rpcMock.fn).toHaveBeenCalledWith("visit_get", { p_walkthrough_id: WID });
    expect(r).toEqual({ ok: true, practice: false, visit: { id: "v1" } });
  });
  it("visit_steps_get() takes no arguments", async () => {
    answer({ ok: true, steps: [{ step_no: 1, key: "greeting", title: "Greeting", hint_text: "x", sort: 1 }] });
    const r = await visitStepsGet();
    expect(rpcMock.fn).toHaveBeenCalledWith("visit_steps_get", {});
    expect(r.steps).toHaveLength(1);
  });
  it("visit_step_mark(p_walkthrough_id, p_step_no, p_action, p_client_time) and never sends p_queued", async () => {
    answer({ ok: true, step: { step_no: 2, started_at: "2026-12-07T17:00:00Z", ended_at: null } });
    await visitStepMark({ walkthroughId: WID, stepNo: 2, action: "start", clientTimeMs: Date.UTC(2026, 11, 7, 17, 0, 0) });
    expect(rpcMock.fn).toHaveBeenCalledWith("visit_step_mark", {
      p_walkthrough_id: WID, p_step_no: 2, p_action: "start", p_client_time: "2026-12-07T17:00:00.000Z",
    });
    expect(Object.keys(rpcMock.fn.mock.calls[0][1])).not.toContain("p_queued");
    await visitStepMark({ walkthroughId: WID, stepNo: 3, action: "end", clientTimeMs: null });
    expect(rpcMock.fn.mock.calls[1][1]).toEqual({ p_walkthrough_id: WID, p_step_no: 3, p_action: "end" }); // no device time known: p_client_time stays at its default
  });
  it("visit_set_over_reason(p_walkthrough_id, p_reason_code, p_reason_text)", async () => {
    answer({ ok: true });
    await visitSetOverReason({ walkthroughId: WID, reasonCode: "other", reasonText: "Fire drill" });
    expect(rpcMock.fn).toHaveBeenCalledWith("visit_set_over_reason", { p_walkthrough_id: WID, p_reason_code: "other", p_reason_text: "Fire drill" });
    await visitSetOverReason({ walkthroughId: WID, reasonCode: "staff_shortage" });
    expect(rpcMock.fn.mock.calls[1][1]).toEqual({ p_walkthrough_id: WID, p_reason_code: "staff_shortage", p_reason_text: null });
  });
  it("a Practice answer passes through untouched", async () => {
    answer({ ok: true, practice: true, home_count: 4, allowed_minutes: 90, grace_minutes: 5, enforce: true, server_now: "2026-12-07T17:00:00Z" });
    const r = await visitGet({ walkthroughId: WID });
    expect(r.practice).toBe(true);
    expect(r.allowed_minutes).toBe(90);
  });
});

describe("database codes read as plain sentences", () => {
  const cases = [
    ["reason_text_required", "Add a few words for “other”."],
    ["no_arrival", "Record your arrival first."],
    ["no_visit", "This visit has not started. Record your arrival first."],
    ["already_checked_out", "You have already checked out."],
    ["step_not_started", "Start this step before you end it."],
  ];
  for (const [code, sentence] of cases) {
    it(`${code} -> "${sentence}" (the database's own wording is not shown)`, async () => {
      answer({ ok: false, code, error: "some other database wording" });
      const r = await visitSetOverReason({ walkthroughId: WID, reasonCode: "other", reasonText: "" });
      expect(r).toEqual({ ok: false, code, error: sentence });
      expect(CODE_MESSAGES[code]).toBe(sentence);
    });
  }
  it("the same mapping applies to every function (no_visit from visit_get, step_not_started from visit_step_mark)", async () => {
    answer({ ok: false, code: "no_visit", error: "x" });
    expect((await visitGet({ walkthroughId: WID })).error).toBe(CODE_MESSAGES.no_visit);
    answer({ ok: false, code: "step_not_started", error: "x" });
    expect((await visitStepMark({ walkthroughId: WID, stepNo: 1, action: "end" })).error).toBe(CODE_MESSAGES.step_not_started);
  });
  it("an unlisted code keeps the database's own sentence", async () => {
    answer({ ok: false, code: "something_new", error: "A new sentence." });
    expect(await visitGet({ walkthroughId: WID })).toEqual({ ok: false, code: "something_new", error: "A new sentence." });
  });
  it("42501 reads 'You do not have access to this.'", async () => {
    answer(null, { code: "42501", message: "You do not have access to this." });
    expect(await visitGet({ walkthroughId: WID })).toEqual({ ok: false, code: "forbidden", error: NO_ACCESS });
    expect(NO_ACCESS).toBe("You do not have access to this.");
  });
  it("a function that is not there (migration not applied) reads 'Not available yet.' for 42883, PGRST202 and the message forms", async () => {
    for (const error of [
      { code: "42883", message: "function public.visit_get(uuid) does not exist" },
      { code: "PGRST202", message: "Could not find the function public.visit_get(p_walkthrough_id) in the schema cache" },
      { code: "", message: "could not find the function" },
    ]) {
      answer(null, error);
      for (const r of [await visitGet({ walkthroughId: WID }), await visitStepsGet(), await visitStepMark({ walkthroughId: WID, stepNo: 1, action: "start" }), await visitSetOverReason({ walkthroughId: WID, reasonCode: "other", reasonText: "x" })]) {
        expect(r.ok).toBe(false);
        expect(r.error).toBe(NOT_AVAILABLE);
      }
    }
    expect(NOT_AVAILABLE).toBe("Not available yet.");
  });
  it("a thrown error (no signal) reads plainly and never throws out of the seam; an empty answer is 'Not available yet.'", async () => {
    rpcMock.fn.mockRejectedValue(new Error("Failed to fetch"));
    expect(await visitGet({ walkthroughId: WID })).toEqual({ ok: false, error: "Failed to fetch" });
    answer(null);
    expect((await visitGet({ walkthroughId: WID })).error).toBe(NOT_AVAILABLE);
  });
});

describe("the two task-closing functions have no database function behind them", () => {
  it("make no call and never pretend to succeed", async () => {
    const a = await visitCloseStepTask({ visitId: "v", step: 1 });
    const b = await visitCloseWalkthroughTask({ visitId: "v" });
    expect(rpcMock.fn).not.toHaveBeenCalled();
    expect(a).toMatchObject({ ok: false, error: NOT_AVAILABLE });
    expect(b).toMatchObject({ ok: false, error: NOT_AVAILABLE });
  });
});

describe("no mock path in production code", () => {
  const SRC = path.resolve(__dirname, "../..");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "__tests__" || e.name === "node_modules" ? [] : walk(p);
    return /\.(jsx?|tsx?)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
  it("no production file under src/ imports visitApiMock or names __mock / VISIT_API_IS_MOCK", () => {
    const hits = walk(SRC).filter((f) => /visitApiMock|__mock\b|VISIT_API_IS_MOCK/.test(fs.readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
  it("visitApi.js itself holds no mock state: it imports supabase and has no __mock export", () => {
    const text = fs.readFileSync(path.join(SRC, "lib/visitApi.js"), "utf8");
    expect(text).toMatch(/from "@\/lib\/supabaseClient"/);
    expect(text).not.toMatch(/export const __mock|MOCK_STEPS|VISIT_API_IS_MOCK/);
  });
});
