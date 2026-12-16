import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { catchUpFailureNotice } from "@/lib/catchUpFailureNotice";

describe("catchUpFailureNotice", () => {
  it("says activation stands but the first invoice must be checked", () => {
    const n = catchUpFailureNotice({ payerLabel: "Private Pay", errorMessage: "boom" });
    expect(n.variant).toBe("destructive");
    expect(n.title).toBe("Catch-up billing did not run");
    expect(n.description).toMatch(/primary billing profile \(Private Pay\) is saved/);
    expect(n.description).toMatch(/Error: boom/);
  });

  it("names the secondary and copes with missing fields", () => {
    const n = catchUpFailureNotice({ isSecondary: true });
    expect(n.description).toMatch(/secondary billing profile is saved/);
    expect(n.description).not.toMatch(/Error:/);
  });

  it("the wizard shows the notice on both catch-up failures, not just the console", () => {
    const src = readFileSync("src/pages/ActivationWizard.jsx", "utf8");
    expect(src.match(/toast\(catchUpFailureNotice\(/g)?.length).toBe(2);
    expect(src).toMatch(/if \(isBillableAlias\(secondaryAlias, verifiedSecondary\)\) \{\s*toast\(catchUpFailureNotice/);
  });
});
