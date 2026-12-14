import { describe, it, expect, vi } from "vitest";
import {
  computeTargetSize, nextQuality, encodeToTarget, MIN_QUALITY, START_QUALITY, TARGET_BYTES, MAX_LONG_EDGE,
} from "@/lib/photoShrink";
import {
  STATUS_LABELS, statusLabel, mergeAnswer, mergeAnswers, answersToArray, itemBlocker, firstBlocker, facilityArg,
  once, formatOpensOn, submitLockedMessage, submitGate, saveDraft, loadDraft, reviewCounts, groupSections, submitSummary, showsHint,
} from "@/lib/overseerWalkthroughLogic";

describe("photoShrink sizing", () => {
  it("scales the long edge to 1600 and keeps ratio", () => {
    expect(computeTargetSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(computeTargetSize(3000, 4000)).toEqual({ width: 1200, height: 1600 });
  });
  it("never enlarges and rejects bad sizes", () => {
    expect(computeTargetSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(computeTargetSize(0, 10)).toBeNull();
    expect(MAX_LONG_EDGE).toBe(1600);
  });
  it("steps quality down but never below the floor", () => {
    let q = START_QUALITY; let n = 0;
    while (q != null && n < 50) { const x = nextQuality(q); if (x == null) break; q = x; n++; }
    expect(q).toBe(MIN_QUALITY);
    expect(nextQuality(MIN_QUALITY)).toBeNull();
  });
  it("stops as soon as the size fits", async () => {
    const encode = vi.fn(async (q) => ({ size: q > 0.7 ? 400000 : 150000 }));
    const r = await encodeToTarget(encode);
    expect(r.fits).toBe(true);
    expect(r.blob.size).toBeLessThanOrEqual(TARGET_BYTES);
    expect(r.quality).toBeLessThanOrEqual(0.7);
  });
  it("gives up at the floor when still too big", async () => {
    const r = await encodeToTarget(async () => ({ size: 900000 }));
    expect(r.fits).toBe(false);
    expect(r.quality).toBe(MIN_QUALITY);
  });
});

describe("walkthrough logic", () => {
  it("status labels", () => {
    expect(STATUS_LABELS.met).toBe("Met");
    expect(statusLabel("needs_attention")).toBe("Needs attention");
    expect(statusLabel("not_met")).toBe("Not met");
    expect(statusLabel("na")).toBe("N/A");
    expect(showsHint("not_met")).toBe(true);
    expect(showsHint("met")).toBe(false);
  });
  it("merges partial answers by item id", () => {
    let m = mergeAnswer({}, "a", { status: "met" });
    m = mergeAnswer(m, "a", { note: "x" });
    expect(m.a).toEqual({ item_id: "a", status: "met", note: "x" });
    expect(answersToArray(mergeAnswer(m, "b", { note: "only note" }))).toHaveLength(1);
  });
  it("local draft wins over server answers", () => {
    const out = mergeAnswers([{ item_id: "a", status: "met" }], { a: { status: "not_met" } });
    expect(out.a.status).toBe("not_met");
  });
  it("draft round trip tolerates broken storage", () => {
    const mem = {}; const st = { setItem: (k, v) => { mem[k] = v; }, getItem: (k) => mem[k] ?? null };
    saveDraft(st, "k", { answers: { a: 1 } });
    expect(loadDraft(st, "k")).toEqual({ answers: { a: 1 } });
    expect(loadDraft({ getItem() { throw new Error("x"); } }, "k")).toBeNull();
    expect(() => saveDraft(null, "k", {})).not.toThrow();
  });
  it("required photo blocks moving on", () => {
    const item = { id: "a", photo_requirement: "required" };
    expect(itemBlocker(item, { status: "met", photo_paths: [] })).toMatch(/photo/);
    expect(itemBlocker(item, { status: "met", photo_paths: ["p"] })).toBeNull();
    expect(itemBlocker({ id: "b", photo_requirement: "optional" }, { status: "met" })).toBeNull();
    expect(firstBlocker([item], { a: { status: "met" } }).item.id).toBe("a");
  });
  it("double tap submits once", async () => {
    const submit = vi.fn(async () => ({ ok: true }));
    const go = once(submit);
    await Promise.all([go(), go(), go()]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it("practice passes a null facility id", () => {
    expect(facilityArg(true, "fac-1")).toBeNull();
    expect(facilityArg(false, "fac-1")).toBe("fac-1");
    expect(facilityArg(false, undefined)).toBeNull();
  });
  it("counts, sections and summary wording", () => {
    const items = [{ id: "a", section: "s", sort: 2 }, { id: "b", section: "s", sort: 1 }, { id: "c", section: "t", sort: 3 }];
    const c = reviewCounts(items, { a: { status: "met", urgent: true }, b: { status: "not_met" } });
    expect(c).toMatchObject({ met: 1, not_met: 1, unanswered: 1, urgent: 1 });
    expect(groupSections(items)[0].items.map((i) => i.id)).toEqual(["b", "a"]);
    expect(submitSummary({ ok: true, tasks_created: 1, urgent_alerts: 0 })).toBe("1 task was created. No urgent alerts were sent.");
    expect(submitSummary({ ok: true, already_submitted: true })).toMatch(/already submitted/);
  });
});

describe("submit gate before the portal opens", () => {
  const closed = { portal_open: false, portal_opens_on: "2026-12-07" };
  it("formats the opening date from the data", () => {
    expect(formatOpensOn("2026-12-07")).toBe("Monday Dec 7");
    expect(formatOpensOn("2026-12-14")).toBe("Monday Dec 14");
    expect(formatOpensOn("nope")).toBe("");
    expect(formatOpensOn("2026-02-31")).toBe("");
  });
  it("shows the exact message and locks Submit on a real home", () => {
    const g = submitGate({ isPractice: false, access: closed });
    expect(g.locked).toBe(true);
    expect(g.message).toBe("Submit opens Monday Dec 7. Your answers are saved as a draft.");
  });
  it("uses the date it is given, not a fixed one", () => {
    expect(submitLockedMessage("2026-12-14")).toBe("Submit opens Monday Dec 14. Your answers are saved as a draft.");
    expect(submitLockedMessage(null)).toMatch(/saved as a draft/);
  });
  it("a missing or failed access answer still locks a real home", () => {
    expect(submitGate({ isPractice: false, access: null }).locked).toBe(true);
    expect(submitGate({ isPractice: false, access: { portal_open: undefined } }).locked).toBe(true);
  });
  it("unlocks once the portal is open", () => {
    expect(submitGate({ isPractice: false, access: { portal_open: true } })).toEqual({ locked: false, message: "" });
  });
  it("Practice Home is never locked", () => {
    expect(submitGate({ isPractice: true, access: closed }).locked).toBe(false);
    expect(submitGate({ isPractice: true, access: null }).locked).toBe(false);
  });
});
