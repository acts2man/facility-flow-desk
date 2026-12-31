import { describe, it, expect, vi } from "vitest";
vi.mock("@/api/base44Client", () => ({ base44: {} }));
import {
  MC_TEXT, MC_CHECK, MC_ALL_FIELDS, MC_STATIC, MC_HUMAN_ONLY, buildMCReferralPayload, referringIndividualName,
} from "@/lib/mcReferralMapping.js";

describe("ECM referral top section (owner, 2026-12-28)", () => {
  it("fills the office details and ticks consent Yes + attestation", () => {
    expect(MC_STATIC[MC_TEXT.REFERRING_ORG]).toBe("Sacramento Senior Care");
    expect(MC_STATIC[MC_TEXT.REFERRER_PHONE]).toBe("916-538-6066");
    expect(MC_STATIC[MC_TEXT.REFERRER_FAX]).toBe("916-367-5336");
    expect(MC_STATIC[MC_TEXT.REFERRER_EMAIL]).toBe("senioradvisors@inbox.sacseniorcarecrm.com");
    expect(MC_STATIC[MC_CHECK.CONSENT_YES]).toBe(true);
    expect(MC_STATIC[MC_CHECK.ATTEST_VALIDATED]).toBe(true);
  });

  it("sends consent Yes and the attestation, never the No box", () => {
    const p = buildMCReferralPayload({ ...MC_STATIC });
    expect(p.checkboxes[MC_CHECK.CONSENT_YES]).toBe(true);
    expect(p.checkboxes[MC_CHECK.ATTEST_VALIDATED]).toBe(true);
    expect(MC_HUMAN_ONLY).toEqual(["undefined_2"]);
    expect("undefined_2" in p.checkboxes).toBe(false);
    expect(p.text_fields[MC_TEXT.REFERRER_PHONE]).toBe("916-538-6066");
  });

  it("referring individual is the signed-in person, blank for the owner login", () => {
    expect(referringIndividualName({ id: "x", full_name: " Sophia Castro " })).toBe("Sophia Castro");
    expect(referringIndividualName({ id: "x", first_name: "Mike", last_name: "Her" })).toBe("Mike Her");
    expect(referringIndividualName({ id: "41e48971-5109-4b7f-b81c-02177f6cf06a", full_name: "Owner" })).toBe("");
    expect(referringIndividualName(null)).toBe("");
  });

  it("leaves the member address blank and not flagged", () => {
    const f = MC_ALL_FIELDS.find((x) => x.key === MC_TEXT.MEMBER_ADDRESS);
    expect(f.kind).toBe("text");
    expect(f.optional).toBe(true);
  });
});
