import { describe, it, expect } from "vitest";
import { filterByCompany, sortTransfers, nextSort, defaultSplitParts, splitProblem, partReference, ALL } from "@/lib/intercompanyTransferList";

const rows = [
  { id: "a", from_llc_id: "L9", to_llc_id: "L1", amount: 5282, expected_by: "2026-12-04" },
  { id: "b", from_llc_id: "L12", to_llc_id: "L3", amount: 1104.07, expected_by: null },
  { id: "c", from_llc_id: "L9", to_llc_id: "L6", amount: 1385.87, expected_by: "2026-12-18" },
];
const v = (t, k) => ({ from: t.from_llc_id, amount: t.amount, expected: t.expected_by }[k]);

describe("intercompany transfer list", () => {
  it("filters by From and To company", () => {
    expect(filterByCompany(rows, { from: "L9" }).map(r => r.id)).toEqual(["a", "c"]);
    expect(filterByCompany(rows, { from: "L9", to: "L6" }).map(r => r.id)).toEqual(["c"]);
    expect(filterByCompany(rows, { from: ALL, to: ALL })).toHaveLength(3);
  });
  it("sorts amounts as numbers and puts blanks last both ways", () => {
    expect(sortTransfers(rows, { key: "amount", dir: "desc" }, v).map(r => r.id)).toEqual(["a", "c", "b"]);
    expect(sortTransfers(rows, { key: "expected", dir: "asc" }, v).map(r => r.id)).toEqual(["a", "c", "b"]);
    expect(sortTransfers(rows, { key: "expected", dir: "desc" }, v).map(r => r.id)).toEqual(["c", "a", "b"]);
    expect(sortTransfers(rows, null, v)).toBe(rows);
  });
  it("a second click flips the direction", () => {
    expect(nextSort(undefined, "from")).toEqual({ key: "from", dir: "asc" });
    expect(nextSort({ key: "from", dir: "asc" }, "from")).toEqual({ key: "from", dir: "desc" });
    expect(nextSort(undefined, "amount").dir).toBe("desc");
  });
});

describe("split into deposits", () => {
  it("fills $5,000 chunks one day apart", () => {
    expect(defaultSplitParts(5282, "2027-01-04")).toEqual([
      { amount: "5000.00", expected: "2027-01-04" },
      { amount: "282.00", expected: "2027-01-05" },
    ]);
    expect(defaultSplitParts(12000, "2026-12-31").map(p => p.expected)).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
  });
  it("needs two or more deposits that add up to the total", () => {
    expect(splitProblem(5282, [{ amount: "5282", expected: "2027-01-04" }])).toMatch(/at least two/);
    expect(splitProblem(5282, [{ amount: "5000", expected: "2027-01-04" }, { amount: "200", expected: "2027-01-05" }])).toMatch(/add up/);
    expect(splitProblem(5282, [{ amount: "5000", expected: "2027-01-04" }, { amount: "282", expected: "" }])).toMatch(/date/);
    expect(splitProblem(5282, [{ amount: "5000", expected: "2027-01-04" }, { amount: "282.00", expected: "2027-01-05" }])).toBeNull();
    expect(splitProblem(0.3, [{ amount: "0.1", expected: "x" }, { amount: "0.2", expected: "x" }])).toBeNull();
  });
  it("labels each deposit in the reference", () => {
    expect(partReference("ICT X", 2, 2)).toBe("ICT X (deposit 2 of 2)");
    expect(partReference("ICT X (deposit 1 of 2)", 1, 3)).toBe("ICT X (deposit 1 of 3)");
    expect(partReference("", 1, 2)).toBe("(deposit 1 of 2)");
  });
});
