// SignWell provider rules (no network). Made-up people only.
import { describe, it, expect } from "vitest";
import { addSigningTags } from "../../../supabase/functions/_shared/pandadocFieldTags.ts";
import { buildSignwellBody, baaSigned, chooseProvider, hideTagText, providerForOwner, isLive, mapSignwellStatus, signwellFormat, signerNumbers } from "../../../supabase/functions/_shared/signwellSend.ts";
import { LIC_604 } from "./fixtures/admissionForms.js";

const people = [
  { role: "resident", name: "Test Person", email: "a@example.com" },
  { role: "administrator", name: "Test Admin", email: "b@example.com" },
];

describe("signwell", () => {
  it("numbers signers in recipient order", () => {
    expect(signerNumbers(people)).toEqual({ resident: 1, administrator: 2 });
  });
  it("writes SignWell tags and keeps PandaDoc tags as default", () => {
    const sw = addSigningTags(LIC_604, { resident: true, administrator: true }, signwellFormat(people));
    expect(sw.xml).toContain("{{signature:1:y}}");
    expect(sw.xml).toContain("{{signature:2:y}}");
    expect(sw.xml).toContain("{{initial:1:y}}");
    expect(sw.xml).not.toContain("{signature:resident");
    expect(addSigningTags(LIC_604, { resident: true }).xml).toContain("{signature:resident___}");
  });
  it("makes tag text white and leaves other text alone", () => {
    const xml = '<w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>Sign: {{signature:1:y}} end</w:t></w:r></w:p>';
    const out = hideTagText(xml);
    expect(out).toContain('<w:color w:val="FFFFFF"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">{{signature:1:y}}</w:t>');
    expect(out).toContain(">Sign: </w:t>");
    expect(out).toContain("> end</w:t>");
  });
  it("builds one document with one file, test mode on by default", () => {
    const b = buildSignwellBody("Form", "f.docx", "QQ==", people, { testMode: true, message: "m", metadata: { a: "b" } });
    expect(b.files).toHaveLength(1);
    expect(b.test_mode).toBe(true);
    expect(b.text_tags).toBe(true);
    expect(b.recipients.map((r) => r.id)).toEqual(["1", "2"]);
  });
  it("maps statuses, picks provider, live switch", () => {
    expect(mapSignwellStatus("Completed")).toBe("completed");
    expect(mapSignwellStatus("Canceled")).toBe("voided");
    expect(mapSignwellStatus("Viewed")).toBe("viewed");
    expect(mapSignwellStatus("weird")).toBe(null);
    expect(chooseProvider(undefined)).toBe("pandadoc");
    expect(chooseProvider(" SignWell ")).toBe("signwell");
    expect(isLive("on")).toBe(true);
    expect(isLive(undefined)).toBe(false);
  });
  it("sends only the made-up test record to SignWell until the agreement is signed", () => {
    expect(providerForOwner("signwell", undefined, "Smith")).toBe("pandadoc");
    expect(providerForOwner("signwell", "off", "Smith")).toBe("pandadoc");
    expect(providerForOwner(undefined, undefined, "SignWellTest")).toBe("signwell");
    expect(providerForOwner("signwell", "on", "Smith")).toBe("signwell");
    expect(providerForOwner(undefined, "on", "Smith")).toBe("pandadoc");
    expect(baaSigned(" ON ")).toBe(true);
  });
});

describe("signwell packet", () => {
  it("puts several files in one document with one recipient list", async () => {
    const { buildSignwellPacketBody, packetFileName } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    const b = buildSignwellPacketBody("Packet", [{ name: "01-a.docx", base64: "QQ==" }, { name: "02-b.docx", base64: "Qg==" }], people, { testMode: true, message: "m", metadata: {} });
    expect(b.files.map((f) => f.name)).toEqual(["01-a.docx", "02-b.docx"]);
    expect(b.recipients).toHaveLength(2);
    expect(b.test_mode).toBe(true);
    expect(packetFileName(0, "LIC 604 Admission Agreement")).toBe("01-LIC-604-Admission-Agreement.docx");
    expect(packetFileName(11, "")).toBe("12-form.docx");
  });
});

describe("signwell choices", () => {
  const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const blank = para("☐ accept") + para("☐ decline");
  it("turns a blank accept/decline pair into one pick-one group for the resident", async () => {
    const { addChoiceTags } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    const r = addChoiceTags(blank, people, "f1");
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({ recipient_id: "1", validation: "exact", exact_value: 1, required: true, checkbox_ids: ["f1_choice1_accept", "f1_choice1_decline"] });
    expect(r.xml).toContain("{{checkbox:1:y:f1_choice1_accept}}");
    expect(r.xml).not.toContain("☐");
  });
  it("leaves a pair staff already ticked alone", async () => {
    const { addChoiceTags } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    const r = addChoiceTags(para("☒ accept") + para("☐ decline"), people);
    expect(r.groups).toHaveLength(0);
  });
  it("warns about blank staff boxes", async () => {
    const { blankStaffChoices } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    expect(blankStaffChoices(para("☐ Single room") + para("☐ Double room"))).toEqual(["Room type"]);
    expect(blankStaffChoices(para("☒ Single room") + para("☐ Double room"))).toEqual([]);
  });
});

describe("signwell gaps", () => {
  const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  it("makes blank room type, ADL and notice fields fillable, and leaves filled ones alone", async () => {
    const { addGapTags } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    const xml = para("☐ Single (private) room") + para("☐ Double (shared) room") + para("Email for notices: ________") + para("Mailing address for notices: typed address");
    const r = addGapTags(xml, people, "f1");
    expect(r.groups[0]).toMatchObject({ recipient_id: "2", validation: "maximum", max_value: 1, required: false });
    expect(r.xml).toContain("{{checkbox:2:n:f1_room1}}");
    expect(r.xml).toContain("{{text:1:n:f1_notice_email}}");
    expect(r.texts).toBe(1);
    const done = addGapTags(para("☒ Single (private) room") + para("☐ Double (shared) room"), people);
    expect(done.groups).toHaveLength(0);
  });
});

describe("signwell sender name", () => {
  it("uses the company name and general address, else the fallback", async () => {
    const { requesterFromSender, buildSignwellPacketBody } = await import("../../../supabase/functions/_shared/signwellSend.ts");
    expect(requesterFromSender({ display_name: " Test Homes LLC ", general_local_parts: ["info"], from_address: "x@testhomes.example" })).toEqual({ name: "Test Homes LLC", email: "info@testhomes.example" });
    expect(requesterFromSender({ display_name: "Test Homes LLC", general_local_parts: [], from_address: "pending" })).toEqual({ name: "Test Homes LLC" });
    expect(requesterFromSender(null).name).toBe("Sacramento Senior Care");
    const b = buildSignwellPacketBody("n", [], people, { testMode: true, message: "m", metadata: {}, requester: { name: "A", email: "a@b.co" } });
    expect(b.custom_requester_name).toBe("A");
    expect(b.custom_requester_email).toBe("a@b.co");
  });
});
