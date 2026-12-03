import { describe, it, expect } from "vitest";
import {
  allowedMinutes, stepGuides, elapsedMinutes, toMs, formatClock, visitState, stepState, reasonRequired, reasonComplete, checkoutBlocker,
  nextStepClosesTask, nextStepIndex, hintFor, minutesLabel, OVERRUN_REASONS, STEPS, WALKTHROUGH_STEP, sessionKey, saveSession, loadSession, clearSession,
} from "@/lib/visitLogic";
import { MOCK_HINTS } from "@/lib/visitApi";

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
  it("0, negative, NaN, null, undefined give null, never Infinity", () => {
    for (const bad of [0, -1, NaN, null, undefined, "x"]) expect(allowedMinutes(bad), String(bad)).toBeNull();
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
    expect(OVERRUN_REASONS.map((r) => r.value)).toEqual(["licensing_visit", "resident_emergency", "staff_shortage", "other"]);
    expect(OVERRUN_REASONS.map((r) => r.label)).toEqual(["Licensing visit", "Resident emergency or AWOL", "Staff shortage", "Other"]);
  });
  it("reasonComplete: a pick is enough, except Other which needs typed text", () => {
    expect(reasonComplete(null)).toBe(false);
    expect(reasonComplete({ value: "", text: "x" })).toBe(false);
    expect(reasonComplete({ value: "bogus", text: "x" })).toBe(false);
    for (const v of ["licensing_visit", "resident_emergency", "staff_shortage"]) expect(reasonComplete({ value: v, text: "" }), v).toBe(true);
    expect(reasonComplete({ value: "other", text: "" })).toBe(false);
    expect(reasonComplete({ value: "other", text: "   " })).toBe(false);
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
  it("the five steps are the locked ones, in order", () => {
    expect(STEPS.map((s) => s.label)).toEqual(["Greeting", "Walkthrough", "Caregiver huddle", "Coach and train", "Write it down and send"]);
  });
});

describe("hints and labels", () => {
  it("hints are looked up by 1-based step", () => {
    expect(hintFor(MOCK_HINTS, 0)).toBe(MOCK_HINTS[0].text);
    expect(hintFor(MOCK_HINTS, 4)).toBe(MOCK_HINTS[4].text);
    expect(hintFor(MOCK_HINTS, 5)).toBe("");
    expect(hintFor(null, 0)).toBe("");
  });
  it("step 4 hint says 'your allowed time' and carries no hard-coded minutes", () => {
    const t = hintFor(MOCK_HINTS, 3);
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
