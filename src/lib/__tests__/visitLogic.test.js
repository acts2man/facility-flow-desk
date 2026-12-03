import { describe, it, expect } from "vitest";
import {
  allowedMinutes, parseVisit, parsePractice, resumeStepIndex, isLaterPacificDay, reasonNeeded, reasonBlocker, CLOSE_STEP_TASKS_ON_NEXT, OVERRUN_GRACE_MINUTES, stepGuides, elapsedMinutes, toMs, formatClock, clockOffsetMs, serverNowMs, visitState, stepState, reasonRequired, reasonComplete, checkoutBlocker,
  nextStepClosesTask, nextStepIndex, hintFor, minutesLabel, OVERRUN_REASONS, STEPS, WALKTHROUGH_STEP, sessionKey, saveSession, loadSession, clearSession,
} from "@/lib/visitLogic";
import { MOCK_STEPS } from "@/components/overseer/visit/__tests__/visitApiMock";

describe("allowedMinutes = 360 / active main homes", () => {
  it("1..6 homes", () => {
    expect([1, 2, 3, 4, 5, 6].map(allowedMinutes)).toEqual([360, 180, 120, 90, 72, 60]);
  });
  it("3 homes is 120 and 4 homes is 90 (the two locked tables)", () => {
    expect(allowedMinutes(3)).toBe(120);
    expect(allowedMinutes(4)).toBe(90);
  });
  it("a count that does not divide evenly stays exact (no early rounding of the limit)", () => {
    expect(allowedMinutes(7)).toBeCloseTo(51.4286, 3);
  });
  it("a count of 0 is treated as 1 (contract V1): 360 minutes, never Infinity", () => {
    expect(allowedMinutes(0)).toBe(360);
    expect(allowedMinutes("0")).toBe(360);
  });
  it("negative, NaN, null, undefined and junk give null", () => {
    for (const bad of [-1, NaN, null, undefined, "x", ""]) expect(allowedMinutes(bad), String(bad)).toBeNull();
  });
});

describe("stepGuides", () => {
  it("120 minutes is exactly 10/45/30/20/15", () => expect(stepGuides(120)).toEqual([10, 45, 30, 20, 15]));
  it("90 minutes is exactly 8/34/22/15/11 (not the scaled 8/34/23/15/11)", () => expect(stepGuides(90)).toEqual([8, 34, 22, 15, 11]));
  it("other counts scale proportionally, rounded, remainder to the last step, and always sum to the allowed time", () => {
    for (const n of [1, 2, 5, 6, 7, 8, 9, 10]) {
      const a = allowedMinutes(n), g = stepGuides(a);
      expect(g).toHaveLength(5);
      expect(g.reduce((s, x) => s + x, 0), `n=${n}`).toBe(Math.round(a));
    }
    expect(stepGuides(72)).toEqual([6, 27, 18, 12, 9]);
    expect(stepGuides(180)).toEqual([15, 68, 45, 30, 22]); // 67.5 rounds to 68; remainder 22 goes last
    expect(stepGuides(360)).toEqual([30, 135, 90, 60, 45]);
  });
  it("bad input gives null", () => { expect(stepGuides(null)).toBeNull(); expect(stepGuides(0)).toBeNull(); expect(stepGuides(NaN)).toBeNull(); });
  it("returns a fresh array each time (callers cannot corrupt the table)", () => {
    const a = stepGuides(120); a[0] = 99;
    expect(stepGuides(120)[0]).toBe(10);
  });
});

describe("the whole-visit clock", () => {
  const T0 = Date.UTC(2026, 11, 7, 17, 0, 0);
  it("runs from arrival to now until departure, then is fixed", () => {
    expect(elapsedMinutes({ arrivalMs: T0, nowMs: T0 + 30 * 60000 })).toBe(30);
    expect(elapsedMinutes({ arrivalMs: T0, departureMs: T0 + 100 * 60000, nowMs: T0 + 500 * 60000 })).toBe(100);
  });
  it("no arrival yet is 0; a clock that reads before arrival (skew) is 0, never negative", () => {
    expect(elapsedMinutes({ arrivalMs: null, nowMs: T0 })).toBe(0);
    expect(elapsedMinutes({ arrivalMs: T0, nowMs: T0 - 5000 })).toBe(0);
  });
  it("toMs reads ISO and rejects junk", () => {
    expect(toMs("2026-12-07T17:00:00Z")).toBe(T0);
    expect(toMs(null)).toBeNull(); expect(toMs("nope")).toBeNull();
  });
  it("formatClock", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(1.5)).toBe("1:30");
    expect(formatClock(75)).toBe("1:15:00");
    expect(formatClock(125.25)).toBe("2:05:15");
  });
});

describe("over-run: a reason only when the WHOLE visit is over allowed + 5", () => {
  it("boundary: allowed, allowed+5 exactly, and just past it", () => {
    expect(reasonRequired(120, 120)).toBe(false);
    expect(reasonRequired(124.99, 120)).toBe(false);
    expect(reasonRequired(125, 120)).toBe(false); // exactly +5 is not over
    expect(reasonRequired(125.01, 120)).toBe(true);
    expect(reasonRequired(200, 120)).toBe(true);
  });
  it("no allowed time (home count unknown) never demands a reason", () => expect(reasonRequired(9999, null)).toBe(false));
  it("visitState: ok, over (amber), overrun (red)", () => {
    expect(visitState(119, 120)).toBe("ok");
    expect(visitState(120, 120)).toBe("ok");
    expect(visitState(121, 120)).toBe("over");
    expect(visitState(125, 120)).toBe("over");
    expect(visitState(126, 120)).toBe("overrun");
    expect(visitState(500, null)).toBe("ok");
  });
  it("step times are guides only: amber when over, and that is all it is", () => {
    expect(stepState(10, 10)).toBe("ok");
    expect(stepState(10.01, 10)).toBe("over");
    expect(stepState(99, NaN)).toBe("ok");
    expect(stepState(99, undefined)).toBe("ok"); // no guide -> never amber
  });
  it("picker has exactly the four locked options", () => {
    expect(OVERRUN_REASONS.map((r) => r.value)).toEqual(["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"]);
    expect(OVERRUN_REASONS.map((r) => r.label)).toEqual(["Licensing visit", "Resident emergency or AWOL", "Staff shortage", "Other"]);
  });
  it("reasonComplete: a pick is enough, except Other which needs typed text", () => {
    expect(reasonComplete(null)).toBe(false);
    expect(reasonComplete({ value: "", text: "x" })).toBe(false);
    expect(reasonComplete({ value: "bogus", text: "x" })).toBe(false);
    for (const v of ["licensing_visit", "resident_emergency_awol", "staff_shortage"]) expect(reasonComplete({ value: v, text: "" }), v).toBe(true);
    expect(reasonComplete({ value: "other", text: "" })).toBe(false);
    expect(reasonComplete({ value: "other", text: "   " })).toBe(false);
    expect(reasonComplete({ value: "other", text: "\u00a0\u00a0" })).toBe(false); // a non-breaking space counts as blank, as in the database
    expect(reasonComplete({ value: "other", text: "\t\n" })).toBe(false);
    expect(reasonComplete({ value: "other", text: "water leak" })).toBe(true);
  });
  it("checkoutBlocker: only the over-run can block; under the limit nothing does, whatever the steps did", () => {
    expect(checkoutBlocker({ elapsed: 125, allowed: 120, reason: null })).toBeNull();
    expect(checkoutBlocker({ elapsed: 126, allowed: 120, reason: null })).toMatch(/Pick a reason/);
    expect(checkoutBlocker({ elapsed: 126, allowed: 120, reason: { value: "staff_shortage", text: "" } })).toBeNull();
    expect(checkoutBlocker({ elapsed: 126, allowed: 120, reason: { value: "other", text: "" } })).toMatch(/Pick a reason/);
  });
});

describe("Next step", () => {
  it("closes every step's task except the walkthrough step", () => {
    expect(STEPS.map((_, i) => nextStepClosesTask(i))).toEqual([true, false, true, true, true]);
    expect(WALKTHROUGH_STEP).toBe(1);
    expect(STEPS[WALKTHROUGH_STEP].key).toBe("walkthrough");
  });
  it("moves one step at a time; the last step hands over to check-out", () => {
    expect([0, 1, 2, 3].map(nextStepIndex)).toEqual([1, 2, 3, 4]);
    expect(nextStepIndex(4)).toBeNull();
    expect(nextStepIndex(-1)).toBeNull();
  });
  it("step keys match Visit-DB's: step 4 is encourage_and_train", () => {
    expect(STEPS.map((s) => s.key)).toEqual(["greeting", "walkthrough", "caregiver_huddle", "encourage_and_train", "write_and_send"]);
  });
  it("the steps' keys and titles equal the rows visit_steps_get returns", () => {
    expect(STEPS.map((s) => [s.key, s.label])).toEqual(MOCK_STEPS.map((r) => [r.key, r.title]));
  });
  it("the five steps are the locked ones, in order", () => {
    expect(STEPS.map((s) => s.label)).toEqual(["Greeting", "Walkthrough", "Caregiver huddle", "Encourage and train", "Write it down and send"]);
  });
});

describe("hints and labels", () => {
  it("tips are looked up by 1-based step_no in the rows visit_steps_get returns", () => {
    expect(hintFor(MOCK_STEPS, 0)).toBe(MOCK_STEPS[0].hint_text);
    expect(hintFor(MOCK_STEPS, 4)).toBe(MOCK_STEPS[4].hint_text);
    expect(hintFor(MOCK_STEPS, 5)).toBe("");
    expect(hintFor(null, 0)).toBe("");
    expect(hintFor([{ step_no: 1, hint_text: "" }], 0)).toBe("");
  });
  it("step 4 tip says 'your allowed time' and carries no hard-coded minutes", () => {
    const t = hintFor(MOCK_STEPS, 3);
    expect(t).toMatch(/your allowed time/i);
    expect(t).not.toMatch(/\d/);
  });
  it("minutesLabel rounds", () => { expect(minutesLabel(51.43)).toBe("51 min"); expect(minutesLabel(120)).toBe("120 min"); expect(minutesLabel(null)).toBe(""); });
});

describe("session keep (reload survival)", () => {
  const mem = () => { const m = {}; return { setItem: (k, v) => { m[k] = v; }, getItem: (k) => (k in m ? m[k] : null), removeItem: (k) => { delete m[k]; }, m }; };
  it("round trip and clear; a broken store never throws", () => {
    const s = mem(), k = sessionKey("f1", false);
    saveSession(s, k, { clientKey: "c", stepIndex: 2 });
    expect(loadSession(s, k)).toEqual({ clientKey: "c", stepIndex: 2 });
    clearSession(s, k); expect(loadSession(s, k)).toBeNull();
    expect(() => saveSession(null, k, {})).not.toThrow();
    expect(loadSession({ getItem: () => "{bad" }, k)).toBeNull();
  });
  it("keys differ per home", () => expect(sessionKey("a", false)).not.toBe(sessionKey("b", false)));
});

describe("threshold exactness: the limit is 360 / homes, only the guides are rounded", () => {
  it("7 homes: not required at 56.4, required at 56.5 (the exact line is 56.4286); the guides use the rounded 51", () => {
    const a = allowedMinutes(7);
    expect(a).toBeCloseTo(51.4286, 4);
    expect(reasonRequired(56.42, a)).toBe(false);
    expect(reasonRequired(56.43, a)).toBe(true);
    expect(stepGuides(a).reduce((s, x) => s + x, 0)).toBe(51);
  });
  it("never rounds the allowed time itself, for any home count 1 to 12", () => {
    for (let n = 1; n <= 12; n++) expect(allowedMinutes(n)).toBe(360 / n);
  });
});

describe("clock offset (server minus device)", () => {
  it("server ahead / behind the phone", () => {
    expect(clockOffsetMs({ serverMs: 10_000 + 90_000, sentMs: 10_000, receivedMs: 10_000 })).toBe(90_000);
    expect(clockOffsetMs({ serverMs: 10_000 - 600_000, sentMs: 10_000, receivedMs: 10_000 })).toBe(-600_000);
  });
  it("uses the midpoint of the round trip", () => {
    // sent at 0, answer received at 4000, server stamped 62000 on its own clock: midpoint 2000, offset 60000
    expect(clockOffsetMs({ serverMs: 62_000, sentMs: 0, receivedMs: 4000 })).toBe(60_000);
  });
  it("bad or impossible input trusts the device clock (0)", () => {
    expect(clockOffsetMs({ serverMs: null, sentMs: 0, receivedMs: 1 })).toBe(0);
    expect(clockOffsetMs({ serverMs: 5, sentMs: 10, receivedMs: 1 })).toBe(0);
    expect(clockOffsetMs({})).toBe(0);
  });
  it("serverNowMs adds the offset and ignores a bad one", () => {
    expect(serverNowMs(1000, 500)).toBe(1500);
    expect(serverNowMs(1000)).toBe(1000);
    expect(serverNowMs(1000, NaN)).toBe(1000);
  });
});

describe("parseVisit: visit_get's visit object", () => {
  const row = { id: "v1", allowed_minutes: 120, home_count: 3, grace_minutes: 5, enforce: true, over: false, closed: false, no_checkout: false, late_checkout: false, minutes_reliable: true, reason_code: null, server_now: "2026-12-07T17:30:00Z" };
  it("reads allowed, home count, grace, enforce, over and server_now as the server gives them", () => {
    expect(parseVisit(row)).toEqual({
      visitId: "v1", allowed: 120, grace: 5, homeCount: 3, enforce: true, over: false, closed: false, noCheckout: false, lateCheckout: false,
      minutesReliable: true, reasonCode: null, serverNowMs: Date.UTC(2026, 11, 7, 17, 30, 0), steps: [], practice: false,
    });
    expect(parseVisit({ ...row, allowed_minutes: 51.4286, grace_minutes: 10 })).toMatchObject({ allowed: 51.4286, grace: 10 });
    expect(parseVisit({ ...row, allowed_minutes: "90", over: true, no_checkout: true })).toMatchObject({ allowed: 90, over: true, noCheckout: true });
  });
  it("a missing or unusable row is null, so the screen says Loading and demands no reason", () => {
    for (const bad of [null, undefined, "x", {}, { ...row, allowed_minutes: null }, { ...row, allowed_minutes: 0 }, { ...row, allowed_minutes: "abc" }, { ...row, grace_minutes: null },
      { ...row, grace_minutes: -1 }, { ...row, enforce: undefined }, { ...row, enforce: "true" }, { ...row, over: null }, { ...row, over: "false" }]) {
      expect(parseVisit(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("a grace of 0 is a real value (no grace), not missing", () => {
    expect(parseVisit({ ...row, grace_minutes: 0 }).grace).toBe(0);
  });
  it("a missing server_now is allowed (null); the clock then keeps its offset", () => {
    expect(parseVisit({ ...row, server_now: undefined }).serverNowMs).toBeNull();
  });
});

describe("reasonNeeded: the SERVER decides (no minutes are calculated here)", () => {
  const v = (o) => ({ enforce: true, over: true, noCheckout: false, ...o });
  it("needed only when over, the guide switch is on, and it is not a later-day check-out", () => {
    expect(reasonNeeded(v({}))).toBe(true);
    expect(reasonNeeded(v({ over: false }))).toBe(false);
    expect(reasonNeeded(v({ enforce: false }))).toBe(false); // nothing blocks when the switch is off
    expect(reasonNeeded(v({ noCheckout: true }))).toBe(false); // the database sets forgot_to_check_out itself
  });
  it("no visit loaded: never needed (Loading demands nothing)", () => {
    expect(reasonNeeded(null)).toBe(false);
    expect(reasonNeeded(undefined)).toBe(false);
  });
  it("reasonBlocker: blocks only when needed and the reason is incomplete", () => {
    expect(reasonBlocker(false, null)).toBeNull();
    expect(reasonBlocker(true, null)).toMatch(/Pick a reason before you check out/);
    expect(reasonBlocker(true, { value: "staff_shortage", text: "" })).toBeNull();
    expect(reasonBlocker(true, { value: "other", text: " " })).toMatch(/Pick a reason/);
  });
  it("there is no fixed Practice home count any more: Practice reads the real counts from visit_get", async () => {
    const logic = await import("@/lib/visitLogic");
    expect(logic.PRACTICE_HOME_COUNT).toBeUndefined();
  });
});

describe("parseVisit carries the step rows", () => {
  const base = { id: "v", allowed_minutes: 120, grace_minutes: 5, enforce: true, over: false, server_now: "2026-12-07T18:00:00Z" };
  it("maps step_no/started_at/ended_at to stepNo/startedMs/endedMs, drops rows outside 1..5, and gives [] when steps is missing", () => {
    const v = parseVisit({ ...base, steps: [
      { step_no: 1, started_at: "2026-12-07T17:00:00Z", ended_at: "2026-12-07T17:10:00Z" },
      { step_no: 2, started_at: "2026-12-07T17:10:00Z", ended_at: null },
      { step_no: 9, started_at: "2026-12-07T17:10:00Z", ended_at: null },
    ] });
    expect(v.steps).toEqual([
      { stepNo: 1, startedMs: Date.parse("2026-12-07T17:00:00Z"), endedMs: Date.parse("2026-12-07T17:10:00Z") },
      { stepNo: 2, startedMs: Date.parse("2026-12-07T17:10:00Z"), endedMs: null },
    ]);
    expect(parseVisit(base).steps).toEqual([]);
  });
});

describe("resumeStepIndex: the first step with no recorded end", () => {
  const e = (n) => ({ stepNo: n, startedMs: 1, endedMs: 2 });
  const o = (n) => ({ stepNo: n, startedMs: 1, endedMs: null });
  it("no rows: step 1 (index 0)", () => { expect(resumeStepIndex([])).toBe(0); expect(resumeStepIndex(undefined)).toBe(0); });
  it("steps 1-2 ended, step 3 started: index 2", () => { expect(resumeStepIndex([e(1), e(2), o(3)])).toBe(2); });
  it("steps 1-2 ended, step 3 has no row: index 2", () => { expect(resumeStepIndex([e(1), e(2)])).toBe(2); });
  it("row order does not matter", () => { expect(resumeStepIndex([o(3), e(2), e(1)])).toBe(2); });
  it("a lost end mark pulls her back to that step, even when a later step has an end", () => { expect(resumeStepIndex([e(1), o(2), e(3)])).toBe(1); });
  it("all five ended: STEP_COUNT, meaning check-out", () => { expect(resumeStepIndex([1, 2, 3, 4, 5].map(e))).toBe(5); });
  it("four ended and the fifth open: the fifth step (index 4)", () => { expect(resumeStepIndex([e(1), e(2), e(3), e(4), o(5)])).toBe(4); });
});

describe("parsePractice: visit_get on a Practice walkthrough", () => {
  const res = { ok: true, practice: true, home_count: 4, allowed_minutes: 90, grace_minutes: 7, enforce: true, server_now: "2026-12-07T18:00:00Z" };
  it("reads the real allowed time, grace, home count and guide switch from the top level", () => {
    expect(parsePractice(res)).toMatchObject({ allowed: 90, grace: 7, homeCount: 4, enforce: true, practice: true, over: false, visitId: null, steps: [] });
  });
  it("is null for a real visit's answer, an unusable one, or nothing", () => {
    expect(parsePractice({ ok: true, practice: false, visit: {} })).toBeNull();
    expect(parsePractice({ ...res, allowed_minutes: 0 })).toBeNull();
    expect(parsePractice({ ...res, allowed_minutes: null })).toBeNull();
    expect(parsePractice({ ...res, grace_minutes: -1 })).toBeNull();
    expect(parsePractice({ ...res, enforce: "yes" })).toBeNull();
    expect(parsePractice(null)).toBeNull();
  });
});

describe("isLaterPacificDay", () => {
  it("same Pacific day is false; the next Pacific day is true; 11 pm Pacific to 1 am Pacific is true; a missing time is false", () => {
    expect(isLaterPacificDay(Date.UTC(2026, 11, 7, 17), Date.UTC(2026, 11, 8, 3))).toBe(false); // 9 am -> 7 pm Pacific
    expect(isLaterPacificDay(Date.UTC(2026, 11, 7, 17), Date.UTC(2026, 11, 8, 17))).toBe(true);
    expect(isLaterPacificDay(Date.UTC(2026, 11, 8, 7), Date.UTC(2026, 11, 8, 9))).toBe(true); // 11 pm Dec 7 -> 1 am Dec 8 Pacific
    expect(isLaterPacificDay(null, 1)).toBe(false);
  });
});

describe("Monday: step tasks are off", () => {
  it("CLOSE_STEP_TASKS_ON_NEXT is false and the pure helpers' default grace is 5", () => {
    expect(CLOSE_STEP_TASKS_ON_NEXT).toBe(false);
    expect(OVERRUN_GRACE_MINUTES).toBe(5);
  });
});
