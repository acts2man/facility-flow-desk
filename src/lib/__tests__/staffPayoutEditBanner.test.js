import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("Staff profile Payout History points to Payments for edits", () => {
  const src = readFileSync("src/pages/StaffDetail.jsx", "utf8");
  it("shows the note with a link to Payments -> History", () => {
    expect(src).toMatch(/data-testid="payout-history-edit-note"/);
    expect(src).toMatch(/to="\/payments\?tab=history"/);
  });
  it("sits inside the payroll-restricted Payout History card", () => {
    const card = src.slice(src.indexOf("Payout History — payroll-restricted"));
    expect(card.indexOf("{showPayroll && (")).toBeGreaterThan(-1);
    expect(card.indexOf("payout-history-edit-note")).toBeGreaterThan(card.indexOf("{showPayroll && ("));
  });
});
