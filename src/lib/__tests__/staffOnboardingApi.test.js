import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import * as api from "@/lib/staffOnboardingApi";

afterEach(() => api.setOnboardingTransport(null));

describe("staffOnboardingApi", () => {
  it("maps a timed session to the rpc arguments and never throws", async () => {
    const seen = [];
    api.setOnboardingTransport(async (n, a) => { seen.push([n, a]); return { data: "sid", error: null }; });
    const r = await api.startSession({ staffId: "s", llc: "L", kind: "renewal_20", module: "r01", trainer: "T" });
    expect(r).toEqual({ ok: true, data: "sid" });
    expect(seen[0][0]).toBe("staff_training_session_start");
    expect(seen[0][1].p_basis).toBe("certified_administrator");
    api.setOnboardingTransport(async () => { throw new Error("boom"); });
    expect((await api.getOnboarding("s")).ok).toBe(false);
  });
  it("only names functions the migration defines", () => {
    const sql = fs.readFileSync("supabase/migrations/20261230125000_staff_onboarding_training.sql", "utf8");
    for (const f of api.ONBOARDING_FUNCTIONS) expect(sql).toContain(`function public.${f}(`);
  });
});

import { shouldAskIsTraining } from "../staffOnboardingApi";
describe("shouldAskIsTraining", () => {
  it("asks only for a known person who never worked here and has not finished", () => {
    expect(shouldAskIsTraining({ known: true, worked_here_before: false, initial_completed: false })).toBe(true);
    expect(shouldAskIsTraining({ known: true, worked_here_before: true, initial_completed: false })).toBe(false);
    expect(shouldAskIsTraining({ known: true, worked_here_before: false, initial_completed: true })).toBe(false);
    expect(shouldAskIsTraining({ known: false })).toBe(false);
    expect(shouldAskIsTraining(null)).toBe(false);
  });
});
