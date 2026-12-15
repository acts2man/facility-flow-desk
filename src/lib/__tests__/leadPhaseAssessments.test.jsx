// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { preAssessmentFlags, sourceLeadId, mergeById, fullAssessmentSummary, PRE_FLAG_LABELS } from "@/lib/leadPhaseAssessments";

vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

const comp = readFileSync("src/components/care/LeadPhaseAssessments.jsx", "utf8");
const tab = readFileSync("src/components/care/AssessmentsTab.jsx", "utf8");
const carry = readFileSync("supabase/migrations/20261215181000_lead_carry_over_at_conversion.sql", "utf8");

describe("lead-phase assessments on the resident tab", () => {
  it("every pre-assessment flag the carry-over knows is labelled here", () => {
    const flags = [...new Set([...carry.matchAll(/'(flag_[a-z_]+)'/g)].map((m) => m[1]))];
    const ours = PRE_FLAG_LABELS.map(([k]) => k);
    for (const f of flags) expect(ours).toContain(f);
  });
  it("shows only the flags that are on", () => {
    expect(preAssessmentFlags({ flag_dementia: true, flag_oxygen: false, flag_fall_risk: true })).toEqual(["Dementia", "Fall risk"]);
    expect(preAssessmentFlags(null)).toEqual([]);
  });
  it("finds the lead by source_lead_id first, else the newest lead pointing here", () => {
    expect(sourceLeadId({ source_lead_id: "L1" }, [{ id: "L2" }])).toBe("L1");
    expect(sourceLeadId({}, [{ id: "A", updated_at: "2026-01-01" }, { id: "B", updated_at: "2026-02-01" }])).toBe("B");
    expect(sourceLeadId({}, [])).toBeNull();
  });
  it("a row found under both ids shows once, newest first", () => {
    const r = mergeById([{ id: 1, completed_at: "2026-01-01" }], [{ id: 1, completed_at: "2026-01-01" }, { id: 2, completed_at: "2026-03-01" }]);
    expect(r.map((x) => x.id)).toEqual([2, 1]);
  });
  it("the Full Assessment summary never carries SSN, payee or legal fields", () => {
    const s = fullAssessmentSummary({ ssn: "123", payee_name: "x", legal_conviction_type: "y", recommendation: "No", not_recommended_reason: "z" });
    expect(JSON.stringify(s)).not.toMatch(/123|"x"|"y"/);
    expect(s.notRecommendedReason).toBe("z");
    expect(comp).not.toMatch(/\bssn\b|payee|legal_/);
  });
  it("looks under the resident id AND the lead id, and writes nothing", () => {
    expect(comp).toMatch(/InPersonAssessment\.filter\(\{ resident_id: residentId \}\)/);
    expect(comp).toMatch(/InPersonAssessment\.filter\(\{ resident_id: leadId \}\)/);
    expect(comp).toMatch(/PreAssessment\.filter\(\{ resident_id: leadId \}\)/);
    expect(comp).not.toMatch(/\.(create|update|delete)\(/);
    expect(tab).toMatch(/<LeadPhaseAssessments residentId=\{residentId\} \/>/);
  });
});
