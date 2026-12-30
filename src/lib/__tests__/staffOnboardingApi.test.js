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

import { buildTrainingLogModel } from "../trainingLogPdf";
describe("buildTrainingLogModel", () => {
  it("fills dates and hours per topic from live entries and ignores voided ones", () => {
    const m = buildTrainingLogModel({
      staffName: "A B", llc: { llc_id: "L1", llc_name: "Co", initial_completed_on: "2026-12-20" },
      modules: [{ kind: "initial_40", module_key: "x", title: "Welcome", hours: 1 }, { kind: "renewal_20", module_key: "r", title: "R" }],
      entries: [
        { module_key: "x", entry_date: "2026-12-02", hours: 0.5, llc_id: "L1" },
        { module_key: "x", entry_date: "2026-12-05", hours: 0.5, llc_id: "L1" },
        { module_key: "x", entry_date: "2026-12-09", hours: 9, llc_id: "L1", voided_at: "2026-12-10" },
      ],
    });
    expect(m.rows).toHaveLength(1);
    expect(m.rows[0].dates).toBe("2026-12-02 - 2026-12-05");
    expect(m.totalHours).toBe(1);
    expect(m.start).toBe("2026-12-02");
    expect(m.completion).toBe("2026-12-20");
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
