// Device-only drafts + required-item rules for the Full Assessment form.
import { describe, it, expect } from "vitest";
import {
  REQUIRED_ITEMS, missingRequiredItems, missingRequiredOnStep, canComplete,
  saveDraft, loadDraft, clearDraft, draftKey, savedLabel, DRAFT_MAX_AGE_MS,
} from "@/lib/assessmentDraft";

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), _m: m };
};

const OK = { ambulatory_status: "Independent", oxygen_flow_rate: "N/A" }; // "No oxygen" counts as an answer
describe("required items: the three owner-confirmed rules plus ambulatory status and oxygen (2026-12-29)", () => {
  it("weight (Demographics), fall history (Mobility & ADLs), elopement (Psychiatric)", () => {
    expect(REQUIRED_ITEMS.map((i) => [i.key, i.step, i.stepName])).toEqual([
      ["weight_lbs", 0, "Demographics"], ["fall_history", 2, "Mobility & ADLs"], ["elopement_risk", 5, "Psychiatric"],
      ["ambulatory_status", 2, "Mobility & ADLs"], ["oxygen_flow_rate", 10, "Care & Transition"],
    ]);
  });
  it("same semantics as before: weight blank/null missing, 0 and '0' present; fall 'No' and elopement any value present", () => {
    const base = { weight_lbs: "", fall_history: "", elopement_risk: "" };
    expect(missingRequiredItems(base).map((i) => i.key)).toEqual(["weight_lbs", "fall_history", "elopement_risk", "ambulatory_status", "oxygen_flow_rate"]);
    expect(missingRequiredItems({ ...base, weight_lbs: null }).map((i) => i.key)).toContain("weight_lbs");
    expect(missingRequiredItems({ ...OK, weight_lbs: "0", fall_history: "No", elopement_risk: "Low" })).toEqual([]);
    expect(missingRequiredItems({ ...OK, weight_lbs: 0, fall_history: "Yes", elopement_risk: "High" })).toEqual([]);
  });
  it("per-step lookup and canComplete", () => {
    const f = { ...OK, weight_lbs: "150", fall_history: "", elopement_risk: "" };
    expect(missingRequiredOnStep(f, 0)).toEqual([]);
    expect(missingRequiredOnStep(f, 2).map((i) => i.message)).toEqual(["Fall history is required to finish"]);
    expect(canComplete(f)).toBe(false);
    expect(canComplete({ ...OK, weight_lbs: "150", fall_history: "No", elopement_risk: "Low" })).toBe(true);
  });
});

describe("device draft storage", () => {
  it("round-trips the form and the step, keyed by lead id", () => {
    const storage = memStore();
    expect(saveDraft("lead-1", { form: { weight_lbs: "140", likes: "tea" }, step: 4 }, { storage, now: 1000 }).ok).toBe(true);
    expect(storage._m.has(draftKey("lead-1"))).toBe(true);
    expect(loadDraft("lead-1", { storage, now: 2000 })).toEqual({ form: { weight_lbs: "140", likes: "tea" }, step: 4, savedAt: 1000 });
    expect(loadDraft("lead-2", { storage })).toBeNull();
  });
  it("never writes the SSN to the device", () => {
    const storage = memStore();
    saveDraft("lead-1", { form: { ssn: "123-45-6789", weight_lbs: "1" }, step: 0 }, { storage });
    expect(storage._m.get(draftKey("lead-1"))).not.toContain("123-45-6789");
    expect(loadDraft("lead-1", { storage }).form.ssn).toBeUndefined();
  });
  it("ignores and removes an expired draft; clearDraft removes one", () => {
    const storage = memStore();
    saveDraft("lead-1", { form: {}, step: 1 }, { storage, now: 0 });
    expect(loadDraft("lead-1", { storage, now: DRAFT_MAX_AGE_MS + 1 })).toBeNull();
    expect(storage._m.size).toBe(0);
    saveDraft("lead-1", { form: {}, step: 1 }, { storage });
    clearDraft("lead-1", { storage });
    expect(storage._m.size).toBe(0);
  });
  it("survives blocked storage and corrupt data without throwing", () => {
    const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); }, removeItem() { throw new Error("x"); } };
    expect(saveDraft("lead-1", { form: {}, step: 0 }, { storage: throwing }).ok).toBe(false);
    expect(loadDraft("lead-1", { storage: throwing })).toBeNull();
    const bad = memStore(); bad.setItem(draftKey("lead-1"), "{not json");
    expect(loadDraft("lead-1", { storage: bad })).toBeNull();
    expect(saveDraft("lead-1", { form: {}, step: 0 }, { storage: null }).ok).toBe(false);
  });
  it("labels the save time", () => {
    expect(savedLabel(1000, 5000)).toBe("Saved just now");
    expect(savedLabel(1, 3 * 60 * 1000 + 1)).toBe("Saved 3 min ago");
    expect(savedLabel(null)).toBe("");
  });
});

describe("oxygen and ambulatory answers", () => {
  it("'No oxygen' (N/A) is an answer; blank is missing; a flow rate is an answer", () => {
    const base = { weight_lbs: "1", fall_history: "No", elopement_risk: "Low", ambulatory_status: "Bedridden" };
    expect(canComplete({ ...base, oxygen_flow_rate: "" })).toBe(false);
    expect(canComplete({ ...base, oxygen_flow_rate: "N/A" })).toBe(true);
    expect(canComplete({ ...base, oxygen_flow_rate: "2 L/min" })).toBe(true);
    expect(canComplete({ ...base, ambulatory_status: "", oxygen_flow_rate: "N/A" })).toBe(false);
  });
});
