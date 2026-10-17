import { describe, it, expect } from "vitest";
import { fromNameForAddress } from "../composerFrom";

// Same shape as ThreadComposer's fromOptions on a Billing team thread.
const OPTIONS = [
  { email: "njohnson@inbox.sacseniorcarecrm.com", name: "Nina Johnson" },
  { email: "billing@sacseniorcarecrm.com", name: "Billing Department" },
];

describe("fromNameForAddress — display name follows the From address", () => {
  it("switching to the personal address sends under the person's name", () => {
    expect(fromNameForAddress(OPTIONS, "njohnson@inbox.sacseniorcarecrm.com", "Billing Department")).toBe("Nina Johnson");
  });
  it("switching to the department address sends under the department name", () => {
    expect(fromNameForAddress(OPTIONS, "billing@sacseniorcarecrm.com", "Nina Johnson")).toBe("Billing Department");
  });
  it("matches regardless of case and spaces", () => {
    expect(fromNameForAddress(OPTIONS, " Billing@SacSeniorCareCRM.com ")).toBe("Billing Department");
  });
  it("uses the fallback only for an address that is not an option", () => {
    expect(fromNameForAddress(OPTIONS, "other@example.com", "Fallback")).toBe("Fallback");
    expect(fromNameForAddress([], "billing@sacseniorcarecrm.com")).toBe("");
  });
});
