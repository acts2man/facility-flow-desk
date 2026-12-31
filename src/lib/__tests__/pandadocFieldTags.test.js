// Signing tags for PandaDoc on the filled admission forms. Fixtures: the live templates' layout (admissionForms.js).
import { describe, it, expect } from "vitest";
import { finishAdmissionForm } from "../../../supabase/functions/_shared/admissionFinish.ts";
import { addSigningTags, PANDADOC_ROLE } from "../../../supabase/functions/_shared/pandadocFieldTags.ts";
import { HOUSE_RULES, LIC_604, paragraphs, zipOf } from "./fixtures/admissionForms.js";

const text = (xml) => paragraphs(xml).join("\n");
const ALL = { resident: true, responsible_party: true, administrator: true };

describe("addSigningTags", () => {
  it("tags every spot of the LIC 604 when all three people sign", () => {
    const { xml, tags } = addSigningTags(LIC_604, ALL);
    expect(tags.map((t) => `${t.role}:${t.kind}`).sort()).toEqual([
      "administrator:date", "administrator:signature", "resident:date", "resident:initials", "resident:signature",
      "responsible_party:date", "responsible_party:signature",
    ]);
    expect(xml).toContain("{signature:responsibleparty___}");
    expect(xml).toContain("{initials:resident___}");
  });

  it("leaves a role nobody signs for exactly as it was", () => {
    const { xml, tags } = addSigningTags(LIC_604, { administrator: true });
    expect(tags.every((t) => t.role === "administrator")).toBe(true);
    expect(xml).not.toContain("{signature:resident");
    expect(xml).not.toContain("{initials:");
  });

  it("uses the responsible party for initials when the resident does not sign", () => {
    const { xml } = addSigningTags(LIC_604, { responsible_party: true });
    expect(xml).toContain("{initials:responsibleparty___}");
  });

  it("puts signature and date tags on a signature line, in place of the blanks", () => {
    const { xml, tags } = addSigningTags(HOUSE_RULES, ALL);
    expect(tags.length).toBeGreaterThan(0);
    expect(text(xml)).toMatch(/\{signature:\w+___\}/);
  });

  it("never invents a role name with an underscore (PandaDoc refuses those)", () => {
    for (const v of Object.values(PANDADOC_ROLE)) expect(v).not.toContain("_");
  });

  it("works on a finished form and every spot gets a tag", () => {
    const zip = zipOf(LIC_604);
    finishAdmissionForm(zip, { formKey: "lic_604", variant: "private_pay", residentName: "Sam Sample", rateForm: null, details: null,
      responsibleParty: { name: "Jane Sample", relationship: "Daughter", phone: "", email: "", address: "" } });
    const once = addSigningTags(zip.xml(), ALL);
    expect(once.tags.length).toBe(7);
  });
});
