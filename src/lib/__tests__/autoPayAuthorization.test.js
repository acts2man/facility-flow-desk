import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { AUTO_PAY_FORMS, cleanFacilityName, letterBody, autoPayText } from "@/lib/autoPayAuthorization";

describe("auto-pay authorization letters", () => {
  it("has two separate forms with the right fees", () => {
    expect(AUTO_PAY_FORMS.card.feePercent).toBe("up to 3% (credit cards only)");
    expect(AUTO_PAY_FORMS.bank.feePercent).toBe("up to 1%");
    expect(AUTO_PAY_FORMS.card.docType).not.toBe(AUTO_PAY_FORMS.bank.docType);
  });

  it("card letter charges a card, bank letter charges a bank account", () => {
    expect(letterBody("card")).toContain("charge my credit/debit card on my behalf");
    expect(letterBody("card")).toContain("processing fee of up to 3%");
    expect(letterBody("card")).toContain("my credit card is charged");
    expect(letterBody("card")).toContain("Debit and prepaid cards are not charged a processing fee");
    expect(letterBody("bank")).toContain("charge my bank account on my behalf");
    expect(letterBody("bank")).toContain("processing fee of up to 1%");
    expect(letterBody("bank")).not.toContain("card");
    for (const v of ["card", "bank"]) expect(letterBody(v).split("{authorized}")).toHaveLength(2);
  });

  it("fills the resident name and leaves the rest blank", () => {
    const t = autoPayText("card", { residentName: "Test Person", facility: "Sample Home" });
    expect(t).toContain("I, Test Person, hereby authorize ________________");
    expect(t).toContain("Name: Test Person");
    expect(t).toContain("Authorized Facility: Sample Home");
    expect(t).toContain("Address: ________________");
    expect(t).not.toContain("Bank Name");
  });

  it("bank form prints blank bank lines and never a number", () => {
    const t = autoPayText("bank", { residentName: "Test Person" });
    expect(t).toContain("Bank Name: ________________");
    expect(t).toContain("Account number: ________________");
    expect(t).toContain("Routing number: ________________");
    expect(t).toContain("Circle Account type: Checking or Savings");
    expect(t.replace("1%", "")).not.toMatch(/\d/);
  });

  it("strips the #NN prefix from home names", () => {
    expect(cleanFacilityName("#10 Sample Home")).toBe("Sample Home");
    expect(cleanFacilityName("Sample Home")).toBe("Sample Home");
    expect(cleanFacilityName(null)).toBe("");
  });

  it("the generator has no input for card or bank numbers and saves names only", () => {
    const src = fs.readFileSync("src/components/documents/AutoPayAuthorizationGenerator.jsx", "utf8");
    expect(src).toContain('handleSave({ residentName, authorizedParty, facility })');
    expect(src).not.toMatch(/useState\([^)]*\)[^;]*(routing|account_?number|card_?number)/i);
    expect(src).not.toMatch(/set(Routing|AccountNumber|CardNumber|BankName)/);
  });

  it("both forms are wired into Document Generators", () => {
    const page = fs.readFileSync("src/pages/Documents.jsx", "utf8");
    for (const id of ["autopay_card_authorization", "autopay_bank_authorization"]) {
      expect(page).toContain(`${id}_generator: <AutoPayAuthorizationGenerator`);
      expect(page).toContain(`${id}: "${id}_generator"`);
    }
  });
});
