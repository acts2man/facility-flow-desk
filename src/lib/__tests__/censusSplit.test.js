import { describe, it, expect } from "vitest";
import { computeCensusSplit } from "@/lib/censusSplit";

// Round to cents the same way the assertions below compare sums, avoiding
// floating-point noise like 999.9999999999999.
const cents = (n) => Math.round(n * 100) / 100;
const sumAmounts = (rows) => cents(rows.reduce((s, r) => s + r.amount, 0));

describe("computeCensusSplit — sum invariant", () => {
  it("$1,000 / 24 residents across a 6-home company sums to EXACTLY $1,000 (per the spec's own example)", () => {
    // 6, 10 residents given in the spec, plus enough more homes to reach 24.
    const census = [
      { facility_id: "f1", facility_name: "Home A", resident_count: 6 },
      { facility_id: "f2", facility_name: "Home B", resident_count: 10 },
      { facility_id: "f3", facility_name: "Home C", resident_count: 8 },
    ];
    const { rows, totalResidents } = computeCensusSplit(census, 1000);
    expect(totalResidents).toBe(24);
    const byName = Object.fromEntries(rows.map((r) => [r.facility_name, r.amount]));
    expect(byName["Home A"]).toBeCloseTo(250.0, 2); // 1000 * 6/24
    expect(byName["Home B"]).toBeCloseTo(416.67, 2); // 1000 * 10/24 = 416.666...
    expect(sumAmounts(rows)).toBe(1000);
  });

  it("an amount that does not divide evenly among many homes still sums exactly (penny-rounding edge case)", () => {
    // 21 residents split 4 ways, $136,000 — none of the per-home shares are
    // exact cents (136000/21 = 6476.190476...).
    const census = [
      { facility_id: "f13", facility_name: "#13 Golden Heritage Senior Care", resident_count: 6 },
      { facility_id: "f17", facility_name: "#17 Golden Heritage Senior Care II", resident_count: 6 },
      { facility_id: "f9", facility_name: "#9 Golden Heritage Senior Care IV", resident_count: 5 },
      { facility_id: "f12", facility_name: "#12 Golden Heritage Senior Care III", resident_count: 4 },
    ];
    const { rows } = computeCensusSplit(census, 136000);
    expect(sumAmounts(rows)).toBe(136000);
    // The remainder cent lands on the largest home; ties (6 == 6) break by
    // facility_name ASC — "#13..." sorts before "#17...".
    const winner = rows.find((r) => r.facility_name.startsWith("#13"));
    const runnerUp = rows.find((r) => r.facility_name.startsWith("#17"));
    expect(winner.amount).toBeGreaterThan(runnerUp.amount);
  });

  it("a second unevenly-dividing amount against the same census also sums exactly", () => {
    const census = [
      { facility_id: "f13", facility_name: "#13 Golden Heritage Senior Care", resident_count: 6 },
      { facility_id: "f17", facility_name: "#17 Golden Heritage Senior Care II", resident_count: 6 },
      { facility_id: "f9", facility_name: "#9 Golden Heritage Senior Care IV", resident_count: 5 },
      { facility_id: "f12", facility_name: "#12 Golden Heritage Senior Care III", resident_count: 4 },
    ];
    const { rows } = computeCensusSplit(census, 330000);
    expect(sumAmounts(rows)).toBe(330000);
  });

  it("a three-home census (12/6/6 of 24) against $225,000 sums exactly, even when it divides evenly", () => {
    const census = [
      { facility_id: "f20", facility_name: "#20 Abounding Peace Elderly Care II", resident_count: 12 },
      { facility_id: "f5", facility_name: "#5 Abounding Peace III Elderly Care", resident_count: 6 },
      { facility_id: "f15", facility_name: "#15 Abounding Peace Elderly Care", resident_count: 6 },
    ];
    const { rows } = computeCensusSplit(census, 225000);
    const byName = Object.fromEntries(rows.map((r) => [r.facility_name, r.amount]));
    expect(byName["#20 Abounding Peace Elderly Care II"]).toBeCloseTo(112500, 2);
    expect(byName["#5 Abounding Peace III Elderly Care"]).toBeCloseTo(56250, 2);
    expect(byName["#15 Abounding Peace Elderly Care"]).toBeCloseTo(56250, 2);
    expect(sumAmounts(rows)).toBe(225000);
  });

  it("many odd-count homes against a small odd amount still sums exactly (stress case)", () => {
    const census = [
      { facility_id: "a", facility_name: "A", resident_count: 1 },
      { facility_id: "b", facility_name: "B", resident_count: 3 },
      { facility_id: "c", facility_name: "C", resident_count: 5 },
      { facility_id: "d", facility_name: "D", resident_count: 7 },
      { facility_id: "e", facility_name: "E", resident_count: 11 },
    ]; // total 27
    const { rows } = computeCensusSplit(census, 100.01);
    expect(sumAmounts(rows)).toBe(100.01);
  });
});

describe("computeCensusSplit — single-home case", () => {
  it("a company with exactly one home gets 100% of the amount, no rounding weirdness", () => {
    const census = [{ facility_id: "only", facility_name: "Only Home", resident_count: 9 }];
    const { rows, totalResidents } = computeCensusSplit(census, 4321.55);
    expect(totalResidents).toBe(9);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(4321.55);
  });

  it("a single home still works even with an amount that has no clean fractional split", () => {
    const census = [{ facility_id: "only", facility_name: "Only Home", resident_count: 1 }];
    const { rows } = computeCensusSplit(census, 33.33);
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(33.33);
  });
});

describe("computeCensusSplit — no data", () => {
  it("returns an empty split (caller must block, never fabricate) when census is empty", () => {
    const { rows, totalResidents } = computeCensusSplit([], 500);
    expect(rows).toEqual([]);
    expect(totalResidents).toBe(0);
  });

  it("returns an empty split when every home has zero residents", () => {
    const census = [
      { facility_id: "f1", facility_name: "Home A", resident_count: 0 },
      { facility_id: "f2", facility_name: "Home B", resident_count: 0 },
    ];
    const { rows, totalResidents } = computeCensusSplit(census, 500);
    expect(rows).toEqual([]);
    expect(totalResidents).toBe(0);
  });
});
