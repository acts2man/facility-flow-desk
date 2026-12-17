import { describe, expect, it } from "vitest";
import { patchFeeWordingXml, CREDIT_WORDING, ACH_WORDING } from "../admissionFeeWording";

const t = (s: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t>${s}</w:t></w:r>`;
const p = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;
const text = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");

describe("patchFeeWordingXml", () => {
  it("rewrites one-paragraph lines, even split across runs", () => {
    const xml = `<w:body>${p(t("Credit/Debit"), t(" Card 3%"))}${p(t("ACH 1%"))}</w:body>`;
    const { xml: out, counts } = patchFeeWordingXml(xml);
    expect(counts).toEqual({ credit: 1, ach: 1 });
    expect(text(out)).toBe(CREDIT_WORDING + ACH_WORDING);
  });

  it("keeps text before and after the line", () => {
    const { xml } = patchFeeWordingXml(p(t("Fee: Credit/Debit Card 3% of the payment, ACH 1% too.")));
    expect(text(xml)).toBe(`Fee: ${CREDIT_WORDING} of the payment, ${ACH_WORDING} too.`);
  });

  it("rewrites label and percentage in separate cells of one row", () => {
    const cell = (x: string) => `<w:tc>${p(t(x))}</w:tc>`;
    const row = `<w:tr>${cell("Credit/Debit Card")}${cell("3%")}</w:tr><w:tr>${cell("ACH")}${cell("1%")}</w:tr>`;
    const { xml, counts } = patchFeeWordingXml(`<w:tbl>${row}</w:tbl>`);
    expect(counts).toEqual({ credit: 1, ach: 1 });
    expect(text(xml)).toBe("Credit card (no fee on debit or prepaid cards)up to 3%ACHup to 1%");
  });

  it("is idempotent and leaves other text alone", () => {
    const once = patchFeeWordingXml(p(t("Credit/Debit Card 3%")) + p(t("Late fee 5%"))).xml;
    const twice = patchFeeWordingXml(once);
    expect(twice.xml).toBe(once);
    expect(twice.counts).toEqual({ credit: 0, ach: 0 });
    expect(text(once)).toContain("Late fee 5%");
  });
});
