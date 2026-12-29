// Everything the CRM writes on an admission form after its tokens are filled: responsible party, the choices ticked
// beforehand, fee wording and the signing colors (supabase/functions/_shared/admissionFinish.ts and what it calls).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { finishAdmissionForm } from "../../../supabase/functions/_shared/admissionFinish.ts";
import {
  resolveResponsibleParty, responsibleName, responsiblePartyFromResident, validatePacketDetails,
} from "../../../supabase/functions/_shared/admissionPacketDetails.ts";
import { findSignerSpots, ROLE_COLORS } from "../../../supabase/functions/_shared/admissionSignerSpots.ts";
import { ADDENDUM, FEE_SCHEDULE, HOUSE_RULES, LIC_604, RATE_SIGNATURES, paragraphs, zipOf } from "./fixtures/admissionForms.js";

const RP = { name: "Jane Sample", relationship: "Daughter", phone: "916-555-0100", email: "jane@example.com", address: "1 Elm St" };
function finish(body, formKey, { details = null, rp = RP, name = "Sam Sample", variant = "private_pay" } = {}) {
  const zip = zipOf(body);
  const res = finishAdmissionForm(zip, { formKey, variant, residentName: name, rateForm: null, details, responsibleParty: rp });
  return { ...res, xml: zip.xml(), lines: paragraphs(zip.xml()) };
}
const has = (r, line) => r.lines.map((l) => l.replace(/_+/g, "_").trim()).includes(line);
/** The fill colors used in the paragraph (or cell) whose text starts with `start`. */
const fills = (xml, tag, start) => {
  const re = new RegExp(`<w:${tag}(?: [^>]*)?>(?:(?!<w:${tag}[ >])[\\s\\S])*?</w:${tag}>`, "g");
  const hit = [...xml.matchAll(re)].map((m) => m[0]).find((x) => paragraphs(tag === "p" ? x : x).join(" ").trim().startsWith(start));
  return [...new Set([...(hit || "").matchAll(/w:fill="([0-9A-F]{6})"/g)].map((m) => m[1]))];
};

describe("responsible party", () => {
  it("comes from the resident's record, and is nobody for self / n/a / the resident's own name", () => {
    expect(responsiblePartyFromResident({
      responsible_party_name: " Jane  Sample ", responsible_party_relationship: "other", responsible_party_relationship_other: "Neighbor",
      responsible_party_phone: "916", responsible_party_email: "j@x.com",
    }, "Sam Sample")).toEqual({ name: "Jane Sample", relationship: "Neighbor", phone: "916", email: "j@x.com", address: "" });
    for (const n of ["", null, "Self", "N/A", "none", "sam  SAMPLE", "jane@example.com"]) expect(responsibleName(n, "Sam Sample")).toBe("");
  });

  it("uses the dialog's version when it was answered, even when cleared", () => {
    const resident = { responsible_party_name: "Jane Sample" };
    expect(resolveResponsibleParty(null, resident, "Sam").name).toBe("Jane Sample");
    expect(resolveResponsibleParty({ responsible_party: { name: "Ann Other" } }, resident, "Sam").name).toBe("Ann Other");
    expect(resolveResponsibleParty({ responsible_party: { name: "" } }, resident, "Sam")).toBeNull();
  });

  it("fills section 2 of the 604 under the right labels and the signature box", () => {
    const r = finish(LIC_604, "lic_604");
    expect(r.warnings).toEqual([]);
    const after = (label) => r.lines.slice(r.lines.indexOf(label));
    expect(after("RESPONSIBLE PERSON").slice(0, 4)).toEqual(["RESPONSIBLE PERSON", "RELATIONSHIP", "Jane Sample", "Daughter"]);
    expect(after("RESPONSIBLE PERSON — ADDRESS").slice(0, 4)).toEqual(["RESPONSIBLE PERSON — ADDRESS", "TELEPHONE", "1 Elm St", "916-555-0100"]);
    expect(after("RESPONSIBLE PERSON — EMAIL (optional, for notice delivery)")[1]).toBe("jane@example.com");
    expect(r.lines).toContain("RESIDENT'S RESPONSIBLE PERSON OR CONSERVATOR (IF APPLICABLE): Jane Sample");
    expect(r.lines).toContain("RESIDENT: Sam Sample");
    expect(r.lines.filter((l) => l === "916-555-0000")).toHaveLength(1); // the home's own telephone is untouched
  });

  it("prints on every other form's signature area", () => {
    for (const [body, key] of [[ADDENDUM, "admissions_addendum"], [FEE_SCHEDULE, "fee_schedule"], [HOUSE_RULES, "house_rules"], [RATE_SIGNATURES, "rate_disclosure"]]) {
      const r = finish(body, key);
      expect(r.warnings, key).toEqual([]);
      expect(r.lines.filter((l) => l === "Responsible Party Name: Jane Sample"), key).toHaveLength(1);
    }
    expect(finish(RATE_SIGNATURES, "rate_disclosure").lines[0]).toMatch(/^Responsible Party \(if any\): Jane Sample/);
  });

  it("leaves the lines blank with nobody on file", () => {
    const r = finish(HOUSE_RULES, "house_rules", { rp: null });
    expect(has(r, "Responsible Party Name: _")).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it("escapes names and says so when a spot is not there", () => {
    const r = finish(HOUSE_RULES, "house_rules", { rp: { ...RP, name: "Jo & <Al>" } });
    expect(r.xml).toContain("Jo &amp; &lt;Al&gt;");
    expect(finish("<w:p><w:r><w:t>Other form</w:t></w:r></w:p>", "lic_604").warnings.join(" ")).toMatch(/Responsible person's name: could not be placed/);
  });
});

describe("choices ticked beforehand", () => {
  const details = {
    room_type: "double", adl: ["dressing", "bathing", "mobility", "other"], adl_other: "Hearing aids", other_meals: "Low salt",
    bedside_care: true, inventory: "decline", capacity: "conservator_person", notices_email: "n@example.com", notices_address: "2 Oak St",
  };
  it("lands on the 604", () => {
    const r = finish(LIC_604, "lic_604", { details });
    expect(r.warnings).toEqual([]);
    expect(has(r, "☐ single room")).toBe(true);
    expect(has(r, "☒ double room")).toBe(true);
    expect(has(r, "☒ (17) Bedside care and tray service when the resident is ill.")).toBe(true);
    expect(has(r, "☐ accept")).toBe(true);
    expect(has(r, "☒ decline")).toBe(true);
    expect(r.lines.some((l) => /^☒ Other meal services described as follows: Low salt/.test(l))).toBe(true);
    const nine = r.lines.find((l) => l.startsWith("(9)"));
    expect(nine).toMatch(/: _X__ dressing, ____ eating, ____ toileting, _X__ bathing, ____ grooming, _X__ mobility tasks, and _X__ other personal care needs: Hearing aids/);
  });
  it("lands on the addendum, with capacity never touching the earlier Other line", () => {
    const r = finish(ADDENDUM, "admissions_addendum", { details: { ...details, capacity: "other", capacity_other: "Niece" } });
    expect(r.warnings).toEqual([]);
    expect(has(r, "☒ Double (shared) room")).toBe(true);
    expect(r.lines.find((l) => l.startsWith("Email for notices"))).toMatch(/n@example\.com/);
    expect(r.lines.find((l) => l.startsWith("Mailing address"))).toMatch(/2 Oak St/);
    const others = r.lines.filter((l) => /Other:/.test(l));
    expect(others[0]).toMatch(/^☐ Other: _+$/);
    expect(others[1]).toMatch(/^☒ Other: Niece/);
  });
  it("changes nothing when left for the overseer", () => {
    const r = finish(LIC_604, "lic_604", { details: null });
    expect(r.lines.find((l) => l.startsWith("(9)"))).not.toMatch(/X/);
    expect(r.lines.filter((l) => l.startsWith("☒"))).toEqual(["☒ I accept the terms above."]);
  });
  it("checks answers before anything is generated", () => {
    expect(validatePacketDetails(null)).toEqual([]);
    expect(validatePacketDetails(details)).toEqual([]);
    expect(validatePacketDetails({ adl: ["other"] }).join()).toMatch(/other personal care needs/);
    expect(validatePacketDetails({ adl: ["flying"], room_type: "tent", capacity: "other" })).toHaveLength(3);
    expect(validatePacketDetails({ responsible_party: { name: "", phone: "916" } }).join()).toMatch(/name/);
  });
});

describe("fee wording on the live table", () => {
  it("updates card and ACH, and nothing else", () => {
    const r = finish(FEE_SCHEDULE, "fee_schedule");
    expect(r.lines.slice(0, 8)).toEqual([
      "Cash, check, or money order", "No processing fee",
      "ACH / Electronic Transfer", "up to 1% of the transaction amount",
      "Credit card (no fee on debit or prepaid cards)", "up to 3% of the transaction amount",
      "Returned / Failed ACH or Check Fee", "$35 per item",
    ]);
  });
});

describe("signing colors", () => {
  it("marks each signer in their own soft color and removes every old highlight", () => {
    for (const [body, key] of [[LIC_604, "lic_604"], [ADDENDUM, "admissions_addendum"], [HOUSE_RULES, "house_rules"], [RATE_SIGNATURES, "rate_disclosure"]]) {
      expect(finish(body, key).xml, key).not.toMatch(/<w:highlight/);
    }
    const f = finish(LIC_604, "lic_604").xml;
    expect(fills(f, "tc", "RESIDENT:")).toEqual([ROLE_COLORS.resident]);
    expect(fills(f, "tc", "RESIDENT'S RESPONSIBLE")).toEqual([ROLE_COLORS.responsible_party]);
    expect(fills(f, "tc", "LICENSEE / FACILITY")).toEqual([ROLE_COLORS.administrator]);
    const h = finish(HOUSE_RULES, "house_rules").xml;
    expect(fills(h, "p", "Resident Signature")).toEqual([ROLE_COLORS.resident]);
    expect(fills(h, "p", "Responsible Party Signature")).toEqual([ROLE_COLORS.responsible_party]);
    expect(fills(h, "p", "Administrator Signature")).toEqual([ROLE_COLORS.administrator]);
  });

  it("gives the same result when the original has no highlights at all", () => {
    const bare = (b) => b.replace(/<w:highlight[^>]*\/>/g, "");
    expect(finish(bare(LIC_604), "lic_604").xml).toBe(finish(LIC_604, "lic_604").xml);
  });

  it("does not color the responsible party's lines when there is none", () => {
    expect(fills(finish(HOUSE_RULES, "house_rules", { rp: null }).xml, "p", "Responsible Party Signature")).toEqual([]);
    expect(finish(LIC_604, "lic_604", { rp: null }).xml).not.toContain(ROLE_COLORS.responsible_party);
  });

  it("colors an open choice and drops the color once it is answered", () => {
    const open = finish(LIC_604, "lic_604").xml;
    expect(fills(open, "p", "(9)")).toEqual([ROLE_COLORS.administrator]);
    expect(fills(open, "p", "☐ accept")).toEqual([ROLE_COLORS.resident]);
    const done = finish(LIC_604, "lic_604", { details: { adl: ["eating"], inventory: "accept" } }).xml;
    expect(fills(done, "p", "(9)")).toEqual([]);
    expect(fills(done, "p", "☒ accept")).toEqual([]);
  });

  it("keeps w:shd in its schema place inside the cell and only one of them", () => {
    const cell = finish(LIC_604, "lic_604").xml.match(/<w:tcPr>(?:(?!<\/w:tcPr>)[\s\S])*FFF2A8[\s\S]*?<\/w:tcPr>/)[0].split("<w:tcPr>").pop();
    expect(cell.match(/<w:shd/g)).toHaveLength(1);
    expect(cell).toMatch(/<\/w:tcBorders><w:shd[^>]*\/><w:tcMar>/);
  });

  it("lists every signer spot in order, for e-signature fields", () => {
    expect(findSignerSpots(finish(LIC_604, "lic_604").xml).map((s) => `${s.role}:${s.kind}`)).toEqual([
      "resident:initials", "resident:signature", "resident:date", "responsible_party:signature", "responsible_party:date",
      "administrator:signature", "administrator:date",
    ]);
    expect(findSignerSpots(finish(HOUSE_RULES, "house_rules").xml)).toHaveLength(6);
  });

  it("is stable when run twice", () => {
    const zip = zipOf(LIC_604);
    const input = { formKey: "lic_604", variant: "private_pay", residentName: "Sam Sample", rateForm: null, details: null, responsibleParty: RP };
    finishAdmissionForm(zip, input);
    const once = zip.xml();
    finishAdmissionForm(zip, input);
    expect(zip.xml().replace(/<\/?w:r>|<w:rPr>|<\/w:rPr>/g, "")).toBe(once.replace(/<\/?w:r>|<w:rPr>|<\/w:rPr>/g, ""));
  });
});

describe("the rate form's own responsible party box", () => {
  const text = fs.readFileSync(path.join(__dirname, "fixtures/rate_disclosure_private_pay.txt"), "utf8");
  const body = text.split("\n").filter(Boolean)
    .map((l) => `<w:p><w:r><w:t xml:space="preserve">${l.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`).join("");
  const withBox = (responsible_party) => {
    const zip = zipOf(body);
    const res = finishAdmissionForm(zip, {
      formKey: "rate_disclosure", variant: "private_pay", residentName: "Sam Sample", details: null, responsibleParty: RP,
      rateForm: {
        type: "initial", responsible_party, original_admission_date: "2027-01-04", reasons: ["other"], reason_other: "Initial admission rate",
        effective_date: "2027-01-04", new: { resident_amount: "5000", resident_per: "month" }, previous: null,
      },
    });
    return { ...res, xml: zip.xml(), lines: paragraphs(zip.xml()) };
  };
  it("wins over the profile on this form, typed or cleared", () => {
    const typed = withBox("Ann Other");
    expect(typed.error).toBeUndefined();
    expect(typed.lines.join("\n")).toContain("Ann Other");
    expect(typed.lines.join("\n")).not.toContain("Jane Sample");
    const cleared = withBox("");
    expect(cleared.error).toBeUndefined();
    expect(cleared.lines.join("\n")).not.toContain("Jane Sample");
    expect(cleared.xml).not.toContain(ROLE_COLORS.responsible_party);
  });
});

describe("generate-admission-document", () => {
  const fn = fs.readFileSync(path.resolve(process.cwd(), "supabase/functions/generate-admission-document/index.ts"), "utf8");
  it("finishes resident and lead forms the same way", () => {
    expect(fn.match(/finishAdmissionForm\(doc\.getZip\(\)/g)).toHaveLength(2);
    expect(fn.match(/validatePacketDetails\(details\)/g)).toHaveLength(2);
    expect(fn).toMatch(/resolveResponsibleParty\(details, resident, residentName\)/);
  });
});
