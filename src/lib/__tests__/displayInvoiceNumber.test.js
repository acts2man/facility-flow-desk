import { describe, it, expect } from "vitest";
import { displayInvoiceNumber } from "../financeUtils";

// The MasterCare PDF/Excel exports strip the legacy "-<initials>" QuickBooks
// suffix (trailing dash + 1–4 resident initials) from the invoice number for
// display only. It must be a no-op for CRM-native numbers that end in digits.
describe("displayInvoiceNumber", () => {
  it("strips a trailing dash + resident initials from legacy numbers", () => {
    expect(displayInvoiceNumber("207-FR")).toBe("207");
    expect(displayInvoiceNumber("1008-WBH")).toBe("1008");
    expect(displayInvoiceNumber("100947-TR")).toBe("100947");
  });

  it("is a no-op when there is no legacy suffix", () => {
    expect(displayInvoiceNumber("207")).toBe("207");
    expect(displayInvoiceNumber("LLC-0001-0042")).toBe("LLC-0001-0042");
  });
});
