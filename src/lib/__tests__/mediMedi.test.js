import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync("src/components/residents/InsuranceTab.jsx", "utf8");

describe("Medi-Medi policy option", () => {
  it("is offered in the dropdown with a hint", () => {
    expect(src).toMatch(/POLICY_OPTIONS = \[[\s\S]*MEDI_MEDI,[\s\S]*\]/);
    expect(src).toMatch(/form\.policy_name === MEDI_MEDI/);
  });
  it("label never contains Medi-Cal (renewal alerts and mailing section key on that text)", () => {
    const label = src.match(/export const MEDI_MEDI = "([^"]+)"/)[1];
    expect(label.toLowerCase()).not.toContain("medi-cal");
    expect(label.toLowerCase()).toContain("medi-medi");
  });
});
