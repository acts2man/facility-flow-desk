import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
describe("Pre-Screen dialog scrolls inside the dialog", () => {
  it("the scroll area is a div, not a fieldset (a fieldset lets content spill past the buttons)", () => {
    const s = readFileSync("src/components/assessment/PreScreen.jsx", "utf8");
    expect(s).toMatch(/<fieldset disabled=\{viewOnly\} className="contents">/);
    expect(s).toMatch(/<div className="overflow-y-auto flex-1[^"]*min-h-0">/);
  });
});
