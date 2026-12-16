import { describe, expect, it } from "vitest";
import { patchSignatureXml, signatureName } from "../admissionSignatureNames.ts";

// Paragraphs copied from a real filled packet (Dec 15), names replaced.
const SZ = '<w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>';
const HL = '<w:rPr><w:highlight w:val="yellow"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>';
const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`;
const nameLine = `<w:p><w:pPr><w:spacing w:after="60" w:before="200"/></w:pPr><w:r>${SZ}${t("Resident Name: ____________________")}</w:r></w:p>`;
const sigLine = `<w:p><w:pPr><w:spacing w:after="60" w:before="200"/></w:pPr><w:r>${HL}${t("Resident Signature")}</w:r><w:r>${SZ}${t(": ____________  Date: ________")}</w:r></w:p>`;
const box = `<w:p><w:pPr><w:ind w:left="360"/></w:pPr><w:r>${SZ}${t("Program portion:  $ ____  per  ☐ day    ☒ month")}</w:r></w:p>`;
const B17 = '<w:rPr><w:highlight w:val="yellow"/><w:b/><w:bCs/><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr>';
const cell = `<w:tc><w:p><w:r>${B17}${t("RESIDENT:")}</w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr>${t(" ")}</w:r></w:p></w:tc>`;
const doc = (body: string) => `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`;
const text = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");

describe("patchSignatureXml", () => {
  it("fills a Resident Name blank line, underlined, label kept", () => {
    const { xml, counts } = patchSignatureXml(doc(nameLine + sigLine), "Jane Q Doe");
    expect(counts.name_lines).toBe(1);
    expect(counts.name_paragraphs_added).toBe(0);
    expect(text(xml)).toContain("Resident Name: Jane Q Doe");
    expect(xml).not.toContain("Resident Name: ____");
    expect(xml).toMatch(/<w:u w:val="single"\/><\/w:rPr><w:t xml:space="preserve">Jane Q Doe</);
  });

  it("adds a printed name above a signature line that has none (rate form)", () => {
    const { xml, counts } = patchSignatureXml(doc(box + sigLine), "Jane Doe");
    expect(counts.name_paragraphs_added).toBe(1);
    const i = text(xml).indexOf("Resident Name: Jane Doe");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(text(xml).indexOf("Resident Signature"));
    expect(xml.split("Jane Doe").length - 1).toBe(1);
    // the added name run carries no highlight
    const start = xml.lastIndexOf("<w:p>", xml.indexOf("Resident Name: "));
    const added = xml.slice(start, xml.indexOf("</w:p>", start));
    expect(added).not.toContain("highlight");
  });

  it("puts the name next to the LIC 604 RESIDENT: label, without highlight", () => {
    const { xml, counts } = patchSignatureXml(doc(`<w:tbl><w:tr>${cell}</w:tr></w:tbl>`), "Jane Doe");
    expect(counts.lic604_resident_cells).toBe(1);
    expect(xml).toContain(`${t("RESIDENT:")}</w:r><w:r><w:rPr><w:b/><w:bCs/><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr>${t(" Jane Doe")}</w:r></w:p>`);
  });

  it("gives each checkbox its own Segoe UI Symbol run and keeps which is ticked", () => {
    const { xml, counts } = patchSignatureXml(doc(box), "Jane Doe");
    expect(counts.checkbox_runs).toBe(1);
    expect(text(xml)).toBe("Program portion:  $ ____  per  ☐ day    ☒ month");
    const runs = [...xml.matchAll(/<w:r>(<w:rPr>.*?<\/w:rPr>)<w:t[^>]*>([^<]*)<\/w:t><\/w:r>/g)];
    for (const [, rPr, s] of runs) {
      const isBox = /^[☐☑☒]$/.test(s);
      expect(rPr.includes('w:ascii="Segoe UI Symbol"')).toBe(isBox);
      if (!isBox) expect(/[☐☑☒]/.test(s)).toBe(false);
    }
    expect(runs.filter(([, , s]) => s === "☐").length).toBe(1);
    expect(runs.filter(([, , s]) => s === "☒").length).toBe(1);
  });

  it("is idempotent", () => {
    const once = patchSignatureXml(doc(nameLine + sigLine + box + box.replace("Program", "Other") + sigLine + `<w:tbl><w:tr>${cell}</w:tr></w:tbl>`), "Jane Doe").xml;
    expect(patchSignatureXml(once, "Jane Doe").xml).toBe(once);
  });

  it("escapes the name and skips name rules with no real name", () => {
    expect(patchSignatureXml(doc(nameLine), "A & B <x>").xml).toContain("A &amp; B &lt;x&gt;");
    for (const n of ["", "  ", "Resident", null]) {
      const { xml, counts } = patchSignatureXml(doc(nameLine + box + sigLine), n);
      expect(counts.name_lines + counts.name_paragraphs_added).toBe(0);
      expect(xml).toContain("Resident Name: ____");
      expect(counts.checkbox_runs).toBe(1);
    }
    expect(signatureName("  Terri   Camba ")).toBe("Terri Camba");
  });
});
