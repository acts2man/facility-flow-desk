import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { REFERRAL_ANSWERS_KEY, canEditReferralForm, referralAnswersRecord, savedReferralAnswers } from "@/lib/mcReferralSend";

const gen = fs.readFileSync("src/components/documents/MasterCareECMReferralGenerator.jsx", "utf8");

describe("referral form: first time Fill out, after that Edit with the saved answers", () => {
  it("stores only text and yes/no answers", () => {
    const rec = referralAnswersRecord({ a: "Jane", b: true, c: { x: 1 }, d: 5, e: "x".repeat(6000) }, "2026-12-28T23:00:00Z");
    expect(rec[REFERRAL_ANSWERS_KEY]).toEqual({ version: 1, saved_at: "2026-12-28T23:00:00Z", values: { a: "Jane", b: true } });
  });

  it("reads them back from a row; an uploaded file has none", () => {
    const doc = { key_findings: referralAnswersRecord({ a: "Jane" }, "t1") };
    expect(savedReferralAnswers(doc)).toEqual({ values: { a: "Jane" }, saved_at: "t1" });
    expect(savedReferralAnswers({ key_findings: null })).toBeNull();
    expect(savedReferralAnswers(null)).toBeNull();
  });

  it("the button says Edit only when the CURRENT referral came from the form", () => {
    const made = { document_type: "mc_referral", file_url: "u1", uploaded_at: "2026-12-28T10:00:00Z", key_findings: referralAnswersRecord({ a: "x" }) };
    const uploaded = { document_type: "mc_referral", file_url: "u2", uploaded_at: "2026-12-28T11:00:00Z", key_findings: null };
    expect(canEditReferralForm([])).toBe(false);
    expect(canEditReferralForm([made])).toBe(true);
    expect(canEditReferralForm([made, uploaded])).toBe(false);
  });

  it("the generator saves the answers on the new row and reopens with them", () => {
    expect(gen).toMatch(/key_findings: referralAnswersRecord\(f\)/);
    expect(gen).toMatch(/savedReferralAnswers\(currentReferralDoc\(rows\)\)/);
    expect(gen).toMatch(/setF\(\{ \.\.\.blankState\(\), \.\.\.saved\.values \}\)/);
    expect(gen).toMatch(/editingSaved \? "Save changes" : "Generate & Save"/);
    expect(gen).toMatch(/Start over from assessments/);
  });
});
