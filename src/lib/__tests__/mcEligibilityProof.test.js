import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { advanceOption } from "../mcLongTermTrackView.js";
import {
  ELIGIBILITY_PROOF_DOC_TYPE, ELIGIBILITY_PROOF_FIRST, eligibilityProofDocs, hasEligibilityProof,
} from "../mcEligibilityProof.js";

const MIG = "supabase/migrations/20261228223500_mc_lt_eligibility_proof_required.sql";
const read = (p) => fs.readFileSync(p, "utf8");
const trackAt = (stage) => ({ id: "t", lead_id: "l", stage });

describe("Anthem eligibility proof (owner decision 2026-12-28: required to move on)", () => {
  it("finds the proof screenshots on a lead, newest first", () => {
    const docs = [
      { id: "a", document_type: "mc_referral", uploaded_at: "2026-12-28T10:00:00Z" },
      { id: "b", document_type: ELIGIBILITY_PROOF_DOC_TYPE, uploaded_at: "2026-12-28T09:00:00Z" },
      { id: "c", document_type: ELIGIBILITY_PROOF_DOC_TYPE, uploaded_at: "2026-12-28T11:00:00Z" },
    ];
    expect(eligibilityProofDocs(docs).map((d) => d.id)).toEqual(["c", "b"]);
    expect(hasEligibilityProof(docs)).toBe(true);
    expect(hasEligibilityProof([docs[0]])).toBe(false);
    expect(hasEligibilityProof(null)).toBe(false);
  });

  it("the card will not leave Verify Anthem eligibility without the screenshot", () => {
    const blocked = advanceOption(trackAt("verify_eligibility"), { preAssessmentDone: true, eligibilityProofDone: false });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe(ELIGIBILITY_PROOF_FIRST);
    expect(advanceOption(trackAt("verify_eligibility"), { preAssessmentDone: true, eligibilityProofDone: true }).allowed).toBe(true);
    // the pre-assessment reason still comes first
    expect(advanceOption(trackAt("verify_eligibility"), { preAssessmentDone: false, eligibilityProofDone: false }).reason)
      .toMatch(/pre-assessment/);
    // later stages are not affected
    expect(advanceOption(trackAt("referral_packet"), { eligibilityProofDone: false }).allowed).toBe(true);
  });

  it("the database refuses the same move with the same sentence, and keeps the file in the lead's folder", () => {
    const m = read(MIG);
    expect(m).toMatch(/d\.lead_id = p_lead_id and d\.document_type = 'anthem_eligibility_proof'/);
    expect(m).toContain(`raise exception '${ELIGIBILITY_PROOF_FIRST.replace(/'/g, "''")}'`);
    expect(m).toContain("lead_document_anthem_proof_own_folder_check");
    expect(m).toMatch(/revoke all on function public\.mc_lt_track_advance\(uuid, text, boolean\) from public, anon;/);
    // still carries the earlier pre-assessment refusal
    expect(m).toContain("Finish the pre-assessment first, then check Anthem eligibility.");
  });

  it("the proof is hidden from the lead's deletable Other Documents list", () => {
    expect(read("src/components/assessment/LeadDocumentsSection.jsx")).toContain("d.document_type !== ELIGIBILITY_PROOF_DOC_TYPE");
  });
});
