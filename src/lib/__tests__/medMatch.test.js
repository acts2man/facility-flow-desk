import { describe, it, expect } from "vitest";
import { compareMeds, compareAgainstMar, prescriptionNumberFlags, parsePerDay, parseStrength, normDrug, describeDifferences } from "../medMatch";

const mar = { name: "Metformin", dosage: "500 mg", frequency: "BID (8AM, 5PM)", route: "oral" };

describe("medMatch", () => {
  it("same order written two ways matches", () => {
    const r = compareMeds(mar, { name: "METFORMIN HCL tablet", dosage: "500mg", frequency: "twice daily", route: "Oral" });
    expect(r.differences).toEqual([]);
    expect(r.same).toBe(true);
  });
  it("flags a different dose", () => {
    const r = compareMeds(mar, { ...mar, dosage: "1000 mg" });
    expect(r.differences.map((d) => d.field)).toContain("dose");
  });
  it("two 250 mg tablets against one 500 mg is still a difference", () => {
    const r = compareMeds({ ...mar, dosage: "500 mg" }, { ...mar, dosage: "250 mg x 2 tabs" });
    expect(r.same).toBe(false);
    expect(r.differences[0].field).toBe("dose");
    expect(r.differences[0].note).toMatch(/total is the same/);
  });
  it("flags a different frequency and different times", () => {
    expect(compareMeds(mar, { ...mar, frequency: "daily" }).differences.map((d) => d.field)).toContain("frequency");
    expect(compareMeds(mar, { ...mar, frequency: "BID (9AM, 6PM)" }).differences.map((d) => d.field)).toContain("times");
  });
  it("flags a different drug", () => {
    expect(compareMeds(mar, { ...mar, name: "Lisinopril" }).differences[0].field).toBe("drug");
  });
  it("never calls it the same when it cannot read one side", () => {
    const r = compareMeds(mar, { name: "Metformin", dosage: "", frequency: "as directed" });
    expect(r.same).toBe(false);
    expect(r.cannotTell).toEqual(expect.arrayContaining(["dose", "frequency"]));
    expect(describeDifferences(r)).toMatch(/Could not compare/);
  });
  it("parses strengths, frequencies and names", () => {
    expect(parseStrength("0.5 g")).toEqual({ value: 500, unit: "mg" });
    expect(parsePerDay("every 8 hours")).toBe(3);
    expect(parsePerDay("1 tab PRN pain")).toBe("prn");
    expect(parsePerDay("QHS")).toBe(1);
    expect(normDrug("Metformin HCl 500 mg tablet")).toBe("metformin");
  });
  it("compares every source against the MAR", () => {
    const out = compareAgainstMar({ mar, list: { ...mar, dosage: "850 mg" }, label: { ...mar }, lic622: { ...mar, frequency: "daily" } });
    expect(out.map((o) => o.source)).toEqual(["list", "lic622"]);
  });
  it("bottle number checks", () => {
    const f = prescriptionNumberFlags([
      { id: "1", medication_name: "Metformin", prescription_number: "100" },
      { id: "2", medication_name: "Metformin", prescription_number: "100" },
      { id: "3", medication_name: "Lisinopril", prescription_number: "200" },
      { id: "4", medication_name: "Lisinopril", prescription_number: "200 " },
      { id: "5", medication_name: "Aspirin", prescription_number: "" },
      { id: "6", medication_name: "Aspirin", prescription_number: "300" },
      { id: "7", medication_name: "Zinc", prescription_number: "300" },
    ]);
    expect(f.map((x) => x.kind).sort()).toEqual(["missing_number", "multi_bottle", "multi_bottle", "number_on_two_drugs"]);
  });
});

import { lineCheck } from "../medListReview";
describe("lineCheck on med list lines", () => {
  const base = { action: "keep", current_name: "Metformin", current_dosage: "500 mg", current_frequency: "BID", current_route: "oral" };
  it("a keep line that really matches shows nothing", () => {
    expect(lineCheck({ ...base, proposed_name: "Metformin", proposed_dosage: "500 mg", proposed_frequency: "twice daily" })).toBe("");
  });
  it("a keep line the AI called unchanged but whose dose differs is flagged", () => {
    expect(lineCheck({ ...base, proposed_dosage: "250 mg x 2 tabs" })).toMatch(/total is the same/);
  });
  it("add and discontinue lines are not checked", () => {
    expect(lineCheck({ ...base, action: "add", proposed_dosage: "1 mg" })).toBe("");
  });
});
