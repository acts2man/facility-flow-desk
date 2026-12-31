// Lead card fixes from the Dec 28 placement training: existing MasterCare Long-Term residents skip the
// track, the work list opens newest first, and the search reads leads fresh each time it opens.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { needsMcLtTrack, isExistingMcLtResident, isMCLongTermLead } from "@/lib/mcLongTermTrack";
import { withMcLtExistingIfSupported } from "@/lib/leadCardFields";
import { nextBestAction, MC_LT_PRE_ASSESSMENT_ACTION, MC_LT_START_ACTION } from "@/lib/nextBestAction";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const ALIASES = [
  { id: "a-lt", alias: "MasterCare Long-Term", canonical: "mastercare_long_term", active: true },
  { id: "a-pp", alias: "Private Pay (Full)", canonical: "private_pay_full", active: true },
];
const lt = { payer_alias_id: "a-lt" };

describe("already a MasterCare Long-Term resident", () => {
  it("is still a MasterCare Long-Term lead, but needs no track", () => {
    const existing = { ...lt, mc_lt_existing_resident: true };
    expect(isMCLongTermLead(existing, ALIASES)).toBe(true);
    expect(needsMcLtTrack(existing, ALIASES)).toBe(false);
    expect(isExistingMcLtResident(existing, ALIASES)).toBe(true);
    expect(needsMcLtTrack(lt, ALIASES)).toBe(true);
    expect(isExistingMcLtResident({ payer_alias_id: "a-pp", mc_lt_existing_resident: true }, ALIASES)).toBe(false);
  });

  it("the save only sends the column when it is ticked or the database already has it", () => {
    expect(withMcLtExistingIfSupported({ a: 1, mc_lt_existing_resident: false }, null)).toEqual({ a: 1 });
    expect(withMcLtExistingIfSupported({ a: 1, mc_lt_existing_resident: true }, null)).toEqual({ a: 1, mc_lt_existing_resident: true });
    expect(withMcLtExistingIfSupported({ a: 1 }, { mc_lt_existing_resident: true })).toEqual({ a: 1, mc_lt_existing_resident: false });
  });

  it("the lead page, pipeline and Placed gate all use needsMcLtTrack", () => {
    expect(read("src/pages/LeadDetail.jsx")).toMatch(/const mcLtEnabled\s*=\s*\n?\s*needsMcLtTrack\(lead, payerAliases\)/);
    expect(read("src/pages/Pipeline.jsx")).toMatch(/needsMcLtTrack\(l, payerAliases\)/);
    expect(read("src/lib/stageMoveGate.js")).toMatch(/needsMcLtTrack/);
  });
});

describe("Next Best Action on a MasterCare Long-Term lead with no track", () => {
  const mcLt = { isMcLt: true, stage: null, waiting: false };
  it("asks for the pre-assessment first, then the track", () => {
    expect(nextBestAction({ status: "lead" }, mcLt)).toBe(MC_LT_PRE_ASSESSMENT_ACTION);
    expect(nextBestAction({ status: "lead", pre_assessment_completed_at: "2026-12-30" }, mcLt)).toBe(MC_LT_START_ACTION);
  });
});

describe("work list and search", () => {
  it("the work list opens on Newest, sorted by created_at", () => {
    const src = read("src/components/pipeline/PipelineWorkList.jsx");
    expect(src).toMatch(/useState\("newest"\)/);
    expect(src).toMatch(/created_at \|\| .*created_date/);
  });

  it("the search reads leads fresh each time it opens", () => {
    const src = read("src/hooks/useGlobalSearch.js");
    const block = src.slice(src.indexOf('queryKey: ["leads", "global-search"]'));
    expect(block.slice(0, 400)).toMatch(/staleTime: 0/);
  });
});
