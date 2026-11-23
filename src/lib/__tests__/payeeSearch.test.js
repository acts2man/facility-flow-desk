import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { staffPayeeOptions, staffMatchesQuery, isInactiveStaff, vendorPayeeOptions, isInactiveVendor } from "@/lib/payeeSearch";

// Manual test: in Expense Coding, open a transaction, set Staff / Contractor,
// type an inactive person's name (or their aka). They must appear with a gray
// "Inactive" tag below the active people, and be selectable.

const STAFF = [
  { id: "a", first_name: "Zed", last_name: "Young", status: "active" },
  { id: "i", first_name: "Masau", last_name: "Magitilailai", status: "inactive", aka_names: ["Mas"] },
  { id: "b", first_name: "Ann", last_name: "Baker", status: "active" },
];

describe("payee search never hides by status", () => {
  it("lists inactive staff, active first", () => {
    expect(staffPayeeOptions(STAFF).map((s) => s.id)).toEqual(["b", "a", "i"]);
    expect(isInactiveStaff(STAFF[1])).toBe(true);
  });
  it("matches an inactive person by name and by aka", () => {
    expect(staffMatchesQuery(STAFF[1], "masau mag")).toBe(true);
    expect(staffMatchesQuery(STAFF[1], "mas")).toBe(true);
    expect(staffMatchesQuery(STAFF[0], "mas")).toBe(false);
  });
  it("lists inactive vendors after active ones", () => {
    const v = [{ id: "1", display_name: "B", is_active: false }, { id: "2", display_name: "C", is_active: true }, { id: "3", display_name: "A", is_active: true }];
    expect(vendorPayeeOptions(v).map((x) => x.id)).toEqual(["3", "2", "1"]);
    expect(isInactiveVendor(v[0])).toBe(true);
  });
  it("the expense pickers carry no status filter", () => {
    for (const f of ["src/pages/ExpenseCoding.jsx", "src/components/transactions/EditCodingModal.jsx"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/staff\]?\)?\.filter\(s => s\.status === "active"\)/);
    }
    expect(readFileSync("src/components/finance/VendorCombobox.jsx", "utf8")).not.toMatch(/\.filter\(\(v\) => v\.is_active !== false\)/);
  });
});
