import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rpcSpy = vi.hoisted(() => ({ calls: [], answer: null }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async (name, args) => { rpcSpy.calls.push({ name, args }); return typeof rpcSpy.answer === "function" ? rpcSpy.answer(name, args) : rpcSpy.answer; } } }));

import * as api from "@/lib/visitApi";

beforeEach(() => { rpcSpy.calls = []; rpcSpy.answer = { data: { ok: true }, error: null }; });

describe("the seam sends the database's own names and argument names", () => {
  it("visit_get / visit_steps_get", async () => {
    await api.visitGet({ walkthroughId: "w" }); await api.visitStepsGet();
    expect(rpcSpy.calls).toEqual([{ name: "visit_get", args: { p_walkthrough_id: "w" } }, { name: "visit_steps_get", args: {} }]);
  });
  it("visit_step_mark sends the client time only when it is a number, and never p_queued", async () => {
    await api.visitStepMark({ walkthroughId: "w", stepNo: 2, action: "end", clientTimeMs: Date.UTC(2026, 11, 8) });
    await api.visitStepMark({ walkthroughId: "w", stepNo: 2, action: "start" });
    expect(rpcSpy.calls[0].args).toEqual({ p_walkthrough_id: "w", p_step_no: 2, p_action: "end", p_client_time: "2026-12-08T00:00:00.000Z" });
    expect(rpcSpy.calls[1].args).toEqual({ p_walkthrough_id: "w", p_step_no: 2, p_action: "start" });
  });
  it("visit_set_over_reason", async () => {
    await api.visitSetOverReason({ walkthroughId: "w", reasonCode: "other", reasonText: "text" });
    expect(rpcSpy.calls[0]).toEqual({ name: "visit_set_over_reason", args: { p_walkthrough_id: "w", p_reason_code: "other", p_reason_text: "text" } });
  });
  it("visit_interrupt and visit_resume", async () => {
    await api.visitInterrupt({ walkthroughId: "w", kind: "stop", reasonCode: "other", reasonText: "t", photoPath: "p.jpg" });
    await api.visitResume({ walkthroughId: "w", skipReason: "no photo here" });
    expect(rpcSpy.calls[0]).toEqual({ name: "visit_interrupt", args: { p_walkthrough_id: "w", p_kind: "stop", p_reason_code: "other", p_reason_text: "t", p_photo_path: "p.jpg", p_skip_reason: null } });
    expect(rpcSpy.calls[1]).toEqual({ name: "visit_resume", args: { p_walkthrough_id: "w", p_photo_path: null, p_skip_reason: "no photo here" } });
  });
});

describe("answers", () => {
  it("the database's code is turned into a plain sentence", async () => {
    rpcSpy.answer = { data: { ok: false, code: "reason_junk", error: "raw sql text" }, error: null };
    expect(await api.visitSetOverReason({ walkthroughId: "w", reasonCode: "other", reasonText: "xxxx" })).toEqual({ ok: false, code: "reason_junk", error: api.CODE_MESSAGES.reason_junk });
  });
  it("visit_set_over_reason's invalid_value keeps the database's own friendly sentence (bad code, or over 500 characters)", async () => {
    for (const error of ["Choose one of the reasons in the list.", "Keep the explanation to 500 characters or fewer."]) {
      rpcSpy.answer = { data: { ok: false, code: "invalid_value", error }, error: null };
      expect(await api.visitSetOverReason({ walkthroughId: "w", reasonCode: "nope", reasonText: "x" })).toEqual({ ok: false, code: "invalid_value", error });
    }
    rpcSpy.answer = { data: { ok: false, code: "invalid_value" }, error: null }; // no sentence from the database: the generic one
    expect((await api.visitSetOverReason({ walkthroughId: "w", reasonCode: "nope", reasonText: "x" })).error).toBe(api.CODE_MESSAGES.invalid_value);
  });
  it("visit_interrupt's own reason codes still map to their sentences", async () => {
    rpcSpy.answer = { data: { ok: false, code: "reason_too_long", error: "raw" }, error: null };
    expect((await api.visitInterrupt({ walkthroughId: "w", kind: "pause", reasonCode: "other", reasonText: "t" })).error).toBe(api.CODE_MESSAGES.reason_too_long);
  });
  it("visit_interrupt's and visit_resume's invalid_value keep the database's own sentences (kind, photo)", async () => {
    for (const error of ["Choose pause or stop.", "The photo is missing or not valid."]) {
      rpcSpy.answer = { data: { ok: false, code: "invalid_value", error }, error: null };
      expect(await api.visitInterrupt({ walkthroughId: "w", kind: "nap", reasonCode: "other", reasonText: "t" })).toEqual({ ok: false, code: "invalid_value", error });
    }
    rpcSpy.answer = { data: { ok: false, code: "invalid_value", error: "The photo is missing or not valid." }, error: null };
    expect(await api.visitResume({ walkthroughId: "w", photoPath: "../x" })).toEqual({ ok: false, code: "invalid_value", error: "The photo is missing or not valid." });
    rpcSpy.answer = { data: { ok: false, code: "invalid_value" }, error: null }; // no sentence from the database: the generic one
    expect((await api.visitInterrupt({ walkthroughId: "w", kind: "nap", reasonCode: "other", reasonText: "t" })).error).toBe(api.CODE_MESSAGES.invalid_value);
    expect((await api.visitResume({ walkthroughId: "w" })).error).toBe(api.CODE_MESSAGES.invalid_value);
  });
  it("visit_step_mark's invalid_value still uses the generic sentence (only the three calls above keep the database's)", async () => {
    rpcSpy.answer = { data: { ok: false, code: "invalid_value", error: "That step is not valid." }, error: null };
    expect((await api.visitStepMark({ walkthroughId: "w", stepNo: 9, action: "end" })).error).toBe(api.CODE_MESSAGES.invalid_value);
  });
  it("'interrupted' keeps the database's own sentence", async () => {
    rpcSpy.answer = { data: { ok: false, code: "interrupted", error: "Your walkthrough is paused. Resume it first." }, error: null };
    expect((await api.visitStepMark({ walkthroughId: "w", stepNo: 1, action: "end" })).error).toBe("Your walkthrough is paused. Resume it first.");
    expect(api.CODE_MESSAGES.interrupted).toBeUndefined();
  });
  it("a refused caller, a missing function and a thrown error are plain failures", async () => {
    rpcSpy.answer = { data: null, error: { code: "42501", message: "denied" } };
    expect(await api.visitGet({ walkthroughId: "w" })).toEqual({ ok: false, code: "forbidden", error: api.NO_ACCESS });
    rpcSpy.answer = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
    expect(await api.visitGet({ walkthroughId: "w" })).toMatchObject({ ok: false, code: "unavailable", error: api.NOT_AVAILABLE });
    rpcSpy.answer = () => { throw new Error("Failed to fetch"); };
    expect(await api.visitGet({ walkthroughId: "w" })).toMatchObject({ ok: false });
  });
  it("a trigger refusal while a pause or stop is open becomes the code 'interrupted'", () => {
    expect(api.normalizeError({ code: "55000", hint: "visit_interrupted", message: "Resume first." })).toEqual({ ok: false, code: "interrupted", error: "Resume first." });
  });
});

describe("what the seam does not have", () => {
  it("exports no step-task call: the five steps are timed checkpoints only", () => {
    expect(Object.keys(api).filter((k) => /task/i.test(k))).toEqual([]);
    expect(Object.keys(api).sort()).toEqual(["CODE_MESSAGES", "NO_ACCESS", "NOT_AVAILABLE", "normalizeError", "visitGet", "visitInterrupt", "visitResume", "visitSetOverReason", "visitStepMark", "visitStepsGet"].sort());
  });
  it("no file in src outside __tests__ imports the test stand-in", () => {
    const hits = [];
    const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) { if (f.name !== "__tests__" && f.name !== "node_modules") walk(p); } else if (/\.(jsx?|tsx?)$/.test(f.name) && /visitApiMock/.test(fs.readFileSync(p, "utf8"))) hits.push(p);
    } };
    walk(path.resolve(__dirname, ".."));
    walk(path.resolve(__dirname, "../../components"));
    expect(hits).toEqual([]);
  });
});
