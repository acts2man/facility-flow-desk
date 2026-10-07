import { describe, it, expect } from "vitest";
import { TAX_ID_DIGITS, VENDOR_REQUIRED_MSG, taxIdErrorMessage } from "@/lib/taxIdErrors";

describe("taxIdErrorMessage", () => {
  it("maps every documented save_staff_tax_id / save_vendor_tax_id code", () => {
    expect(taxIdErrorMessage({ error: "not_authorized" }))
      .toBe("You are not authorized to save tax IDs.");
    expect(taxIdErrorMessage({ error: "PIN_NOT_SET" }))
      .toBe("Set your 6-digit PIN in your profile first (click your name, top right).");
    expect(taxIdErrorMessage({ error: "LOCKED" }))
      .toBe("Locked after too many failed PIN attempts. Try again in 15 minutes.");
    expect(taxIdErrorMessage({ error: "tax_id_type_required" }))
      .toBe("Select an ID type before saving a tax ID.");
    expect(taxIdErrorMessage({ error: "no_linked_vendor" })).toBe(VENDOR_REQUIRED_MSG);
    expect(taxIdErrorMessage({ error: "vendor_not_found" }))
      .toBe("This vendor record no longer exists. Reload the page and try again.");
  });

  it("surfaces the remaining attempts on a wrong PIN", () => {
    expect(taxIdErrorMessage({ error: "INVALID_PIN", attempts_remaining: 2 }))
      .toBe("Incorrect PIN. 2 attempts remaining.");
  });

  it("says 0 attempts remaining when the RPC omits the count", () => {
    expect(taxIdErrorMessage({ error: "INVALID_PIN" }))
      .toBe("Incorrect PIN. 0 attempts remaining.");
  });

  it("passes through the RPC's own wording for the digit-count rejection", () => {
    expect(taxIdErrorMessage({ error: "Tax ID must be exactly 9 digits" }))
      .toBe("Tax ID must be exactly 9 digits");
  });

  it("never returns an empty message, even for an unknown or absent error", () => {
    expect(taxIdErrorMessage({ error: "something_new" })).toBe("something_new");
    expect(taxIdErrorMessage({})).toBe("The tax ID could not be saved.");
    expect(taxIdErrorMessage()).toBe("The tax ID could not be saved.");
  });

  it("agrees with the backend on the required digit count", () => {
    expect(TAX_ID_DIGITS).toBe(9);
  });
});
