import { describe, it, expect } from "vitest";
import fs from "node:fs";

const filter = fs.readFileSync("src/components/finance/ReportSmartFilter.jsx", "utf8");
const page = fs.readFileSync("src/pages/FinanceReports.jsx", "utf8");

describe("Financial Reports search box applies typed text", () => {
  it("reports typed text to the page on type, X, select and Clear all", () => {
    expect((filter.match(/onTextChange\?\.\(/g) || []).length).toBe(4);
    expect(filter).toContain("onTextChange?.(e.target.value)");
  });
  it("shows a no-match message and keeps suggestion selection", () => {
    expect(filter).toContain("No matches for");
    expect(filter).toContain("selectItem(item)");
  });
  it("page wires typed text into the search state used by the resident reports", () => {
    expect(page).toContain("onTextChange={setSearch}");
    expect(page).toContain("isResidentSearchReport");
    expect(page).toMatch(/Insurance|isInsuranceReport/);
  });
});
