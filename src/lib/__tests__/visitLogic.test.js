import { describe, it, expect } from "vitest";
import {
  allowedMinutes, stepGuides, parseVisit, parsePractice, resumeStepIndex, reasonNeeded, activeMinutes, practiceActiveMinutes, clockOffsetMs,
  serverNowMs, formatClock, visitState, stepState, reasonRequired, nextStepIndex, hintFor, minutesLabel, evidenceProblem, evidenceArgs,
  interruptProblem, isLaterPacificDay, STEPS, STEP_COUNT, PAUSE_CAP_MS, durationLabel, visitPlan,
} from "@/lib/visitLogic";

const T = Date.UTC(2026, 11, 8, 17, 0, 0);
const REAL = "Two caregivers called out and I covered the shift.";
const raw = (extra = {}) => ({
  id: "v1", allowed_minutes: 120, grace_minutes: 5, home_count: 3, enforce: true, over: false, closed: false, no_checkout: false,
  arrival_at: new Date(T).toISOString(), server_now: new Date(T + 30 * 60000).toISOString(), elapsed_microseconds: 30 * 60000000,
  pause_allowance_left_microseconds: 3600 * 1000000, interruption: null, stop_used: false, steps: [], ...extra,
});

describe("allowed time and guides", () => {
  it("360 divided by the number of homes", () => {
    expect(allowedMinutes(3)).toBe(120); expect(allowedMinutes(4)).toBe(90); expect(allowedMinutes(5)).toBe(72); expect(allowedMinutes(1)).toBe(120); expect(allowedMinutes(2)).toBe(120); expect(allowedMinutes(0)).toBe(120);
    expect(allowedMinutes(null)).toBeNull(); expect(allowedMinutes("x")).toBeNull();
  });
  it("120 and 90 minute guides are Troy's tables", () => {
    expect(stepGuides(120)).toEqual([10, 45, 30, 20, 15]);
    expect(stepGuides(90)).toEqual([8, 34, 22, 15, 11]);
    expect(stepGuides(null)).toBeNull();
  });
  it("other totals scale and always add up to the allowed time", () => {
    for (const total of [72, 60, 180, 360, 45]) expect(stepGuides(total).reduce((a, b) => a + b, 0)).toBe(total);
  });
  it("there are five steps, the fourth keyed by the database's own key", () => {
    expect(STEP_COUNT).toBe(5);
    expect(STEPS.map((s) => s.key)).toEqual(["greeting", "walkthrough", "caregiver_huddle", "encourage_and_train", "write_and_send"]);
  });
});

describe("parseVisit", () => {
  it("reads the active time, the open interruption and the pause left", () => {
    const v = parseVisit(raw({ interruption: { id: "i1", kind: "pause", started_at: new Date(T).toISOString() }, pause_allowance_left_microseconds: 600 * 1000000, stop_used: true }));
    expect(v.activeMs).toBe(30 * 60000);
    expect(v.interruption).toMatchObject({ id: "i1", kind: "pause" });
    expect(v.pauseLeftMs).toBe(600000);
    expect(v.stopUsed).toBe(true);
  });
  it("is unusable (null) when the allowed time, grace or flags are missing", () => {
    expect(parseVisit(null)).toBeNull();
    expect(parseVisit(raw({ allowed_minutes: null }))).toBeNull();
    expect(parseVisit(raw({ grace_minutes: -1 }))).toBeNull();
    expect(parseVisit(raw({ enforce: "yes" }))).toBeNull();
    expect(parseVisit(raw({ over: undefined }))).toBeNull();
  });
  it("an unknown interruption kind is ignored", () => { expect(parseVisit(raw({ interruption: { id: "x", kind: "nap" } })).interruption).toBeNull(); });
  it("practice answers are read from the top level and carry no stored visit", () => {
    const p = parsePractice({ ok: true, practice: true, home_count: 3, allowed_minutes: 120, grace_minutes: 5, enforce: true, server_now: new Date(T).toISOString() });
    expect(p).toMatchObject({ practice: true, allowed: 120, enforce: true, visitId: null, interruption: null });
    expect(parsePractice({ ok: true, practice: false })).toBeNull();
  });
});

describe("active minutes", () => {
  const v = (extra) => parseVisit(raw(extra));
  const now = T + 40 * 60000; // 10 minutes after the read
  it("runs from the database's answer when nothing is open", () => { expect(activeMinutes(v(), now)).toBeCloseTo(40, 5); });
  it("a stop is taken out in full: the clock does not move", () => {
    expect(activeMinutes(v({ interruption: { id: "i", kind: "stop", started_at: new Date(T).toISOString() } }), now)).toBeCloseTo(30, 5);
  });
  it("a pause is excused up to what is left of the 60 minutes, then it counts again", () => {
    const paused = (leftMin) => v({ interruption: { id: "i", kind: "pause", started_at: new Date(T).toISOString() }, pause_allowance_left_microseconds: leftMin * 60000000 });
    expect(activeMinutes(paused(60), now)).toBeCloseTo(30, 5);   // 10 min into a fresh pause: excused
    expect(activeMinutes(paused(4), now)).toBeCloseTo(36, 5);    // only 4 min left: the other 6 count
    expect(activeMinutes(paused(0), now)).toBeCloseTo(40, 5);    // allowance used up: counts in full
  });
  it("a closed visit is fixed", () => { expect(activeMinutes(v({ closed: true }), now + 99 * 60000)).toBeCloseTo(30, 5); });
  it("practice follows the same arithmetic on the screen: stop in full, pause up to 60 minutes in all", () => {
    const base = { arrivalMs: T, nowMs: T + 200 * 60000 };
    expect(practiceActiveMinutes(base)).toBe(200);
    expect(practiceActiveMinutes({ ...base, stoppedMs: 50 * 60000 })).toBe(150);
    expect(practiceActiveMinutes({ ...base, pausedMs: 30 * 60000 })).toBe(170);
    expect(practiceActiveMinutes({ ...base, pausedMs: 90 * 60000 })).toBe(140); // capped at 60
    expect(practiceActiveMinutes({ ...base, open: { kind: "pause", startedMs: T + 100 * 60000 } })).toBe(140); // open pause: 100 min, capped at 60
    expect(practiceActiveMinutes({ ...base, departureMs: T + 100 * 60000 })).toBe(100);
    expect(PAUSE_CAP_MS).toBe(3600000);
  });
});

describe("reason, colours, clock", () => {
  it("a reason is needed only on an enforced, over, not-late visit", () => {
    expect(reasonNeeded(parseVisit(raw({ over: true })))).toBe(true);
    expect(reasonNeeded(parseVisit(raw({ over: true, enforce: false })))).toBe(false);
    expect(reasonNeeded(parseVisit(raw({ over: true, no_checkout: true })))).toBe(false);
    expect(reasonNeeded(parseVisit(raw()))).toBe(false);
    expect(reasonNeeded(null)).toBe(false);
  });
  it("practice works 'over' out as past allowed + grace", () => {
    expect(reasonRequired(124, 120, 5)).toBe(false); expect(reasonRequired(126, 120, 5)).toBe(true); expect(reasonRequired(10, null)).toBe(false);
  });
  it("visit and step states colour only", () => {
    expect(visitState(100, 120, 5)).toBe("ok"); expect(visitState(122, 120, 5)).toBe("over"); expect(visitState(126, 120, 5)).toBe("overrun");
    expect(stepState(11, 10)).toBe("over"); expect(stepState(9, 10)).toBe("ok"); expect(stepState(9, NaN)).toBe("ok");
  });
  it("formats the clock and labels minutes", () => {
    expect(formatClock(0)).toBe("0:00"); expect(formatClock(30)).toBe("30:00"); expect(formatClock(61.5)).toBe("1:01:30");
    expect(minutesLabel(119.6)).toBe("120 min"); expect(minutesLabel(null)).toBe("");
  });
  it("corrects the device clock by the server's midpoint", () => {
    expect(clockOffsetMs({ serverMs: 1000, sentMs: 0, receivedMs: 200 })).toBe(900);
    expect(clockOffsetMs({ serverMs: NaN, sentMs: 0, receivedMs: 200 })).toBe(0);
    expect(serverNowMs(5000, 900)).toBe(5900);
  });
  it("steps move forward one at a time and the last hands over to check-out", () => {
    expect(nextStepIndex(0)).toBe(1); expect(nextStepIndex(3)).toBe(4); expect(nextStepIndex(4)).toBeNull();
  });
  it("finds the tip for a step", () => {
    const rows = [{ step_no: 2, hint_text: "Walk it." }];
    expect(hintFor(rows, 1)).toBe("Walk it."); expect(hintFor(rows, 0)).toBe(""); expect(hintFor(null, 0)).toBe("");
  });
  it("a Pacific day later is a late check-out fallback", () => {
    expect(isLaterPacificDay(Date.UTC(2026, 11, 8, 20), Date.UTC(2026, 11, 9, 20))).toBe(true);
    expect(isLaterPacificDay(Date.UTC(2026, 11, 8, 20), Date.UTC(2026, 11, 8, 23))).toBe(false);
  });
});

describe("resume position", () => {
  const step = (n, started, ended) => ({ stepNo: n, startedMs: started, endedMs: ended });
  it("is the first step with no recorded end; all five ended is check-out", () => {
    expect(resumeStepIndex([])).toBe(0);
    expect(resumeStepIndex([step(1, 1, 2), step(2, 2, 3), step(3, 3, null)])).toBe(2);
    expect(resumeStepIndex([step(1, 1, null), step(2, 2, 3)])).toBe(0); // a lost end pulls her back
    expect(resumeStepIndex([1, 2, 3, 4, 5].map((n) => step(n, 1, 2)))).toBe(5);
  });
});

describe("evidence and interruption rules", () => {
  it("evidence is a photo OR a typed reason of 10 to 500 characters", () => {
    expect(evidenceProblem({ photoPath: "a.jpg" })).toBeNull();
    expect(evidenceProblem({})).toMatch(/photo/);
    expect(evidenceProblem({ skipReason: "short" })).toMatch(/at least 10/);
    expect(evidenceProblem({ skipReason: "The door was locked." })).toBeNull();
    expect(evidenceProblem({ skipReason: "a".repeat(501) })).toMatch(/500/);
  });
  it("sends exactly one of the two", () => {
    expect(evidenceArgs({ photoPath: "a.jpg", skipReason: "ignored text here" })).toEqual({ photoPath: "a.jpg", skipReason: null });
    expect(evidenceArgs({ skipReason: "  The door was locked.  " })).toEqual({ photoPath: null, skipReason: "The door was locked." });
  });
  const good = { kind: "pause", reason: { code: "other", text: REAL }, evidence: { photoPath: "a.jpg" } };
  it("a pause or stop needs a kind, the code and typed explanation, and evidence", () => {
    expect(interruptProblem(good)).toBeNull();
    expect(interruptProblem({ ...good, kind: "nap" })).toMatch(/pause or stop/);
    expect(interruptProblem({ ...good, reason: { code: "", text: REAL } })).toMatch(/Choose a reason/);
    expect(interruptProblem({ ...good, reason: { code: "other", text: "" } })).toMatch(/explanation/);
    expect(interruptProblem({ ...good, reason: { code: "other", text: "x".repeat(25) } })).toMatch(/repeated characters/);
    expect(interruptProblem({ ...good, evidence: {} })).toMatch(/photo/);
  });
  it("a second stop is refused", () => { expect(interruptProblem({ ...good, kind: "stop", stopUsed: true })).toMatch(/already been stopped/); });
});

describe("the visit plan (owner decision 2026-12-18)", () => {
  it("says the allowed time in hours and minutes", () => {
    expect(durationLabel(120)).toBe("2 hours"); expect(durationLabel(90)).toBe("1 hour 30 minutes"); expect(durationLabel(72)).toBe("1 hour 12 minutes");
    expect(durationLabel(45)).toBe("45 minutes"); expect(durationLabel(null)).toBe(""); expect(durationLabel("x")).toBe("");
  });
  it("lists the five parts with their guide minutes, and no minutes when the allowed time is unknown", () => {
    expect(visitPlan(120).map((p) => p.minutes)).toEqual([10, 45, 30, 20, 15]);
    expect(visitPlan(90).map((p) => p.minutes)).toEqual([8, 34, 22, 15, 11]);
    expect(visitPlan(null).map((p) => p.minutes)).toEqual([null, null, null, null, null]);
    expect(visitPlan(120).map((p) => p.label)).toEqual(STEPS.map((s) => s.label));
    for (const p of visitPlan(120)) expect(p.text.length).toBeGreaterThan(20);
  });
  it("the database counts at least 3 homes too (migration 20261218171500), so the screen and the server agree", async () => {
    const fs = await import("node:fs");
    const sql = fs.readFileSync("supabase/migrations/20261218171500_visit_two_hour_cap_practice_for_overseers.sql", "utf8");
    expect(sql.match(/greatest\(count\(\*\), 3\)/g)).toHaveLength(2);
    expect(sql).not.toMatch(/greatest\(count\(\*\), 1\)/);
  });
});
