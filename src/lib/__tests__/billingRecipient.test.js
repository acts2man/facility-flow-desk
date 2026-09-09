import { describe, it, expect } from "vitest";
import { resolveBillingRecipient, contactTypeLabel } from "../billingRecipient";

// Mirrors the production shape: payer_alias.invoice_email is the only thing
// that locks a profile's billing email. No canonical/name is special-cased.
const MC_LONG_TERM = {
  id: "alias-mc-lt",
  alias: "MasterCare Long-Term",
  invoice_email: "billing@mastercareplan.com",
};
const PRIVATE_PAY = {
  id: "alias-pp",
  alias: "Private Pay (Resident's Portion)",
  invoice_email: null,
};

describe("resolveBillingRecipient", () => {
  it("uses the alias email when the profile has no emails at all (Jo Galvin case)", () => {
    const profile = {
      id: "0b5cd4ca-2e58-4996-a252-4409b94e180a",
      payer_alias_id: MC_LONG_TERM.id,
      payer_email: null,
      billing_contact_email: null,
      billing_contact_type: null,
      billing_entity_id: null,
    };
    const r = resolveBillingRecipient(profile, MC_LONG_TERM);
    expect(r).toEqual({
      email: "billing@mastercareplan.com",
      source: "payer_alias",
      label: "Billed to MasterCare Long-Term",
      locked: true,
      aliasName: "MasterCare Long-Term",
    });
    expect(r.label).not.toMatch(/Responsible Party/i);
  });

  it("alias email wins over a conflicting profile contact email and payer email", () => {
    const profile = {
      payer_alias_id: MC_LONG_TERM.id,
      billing_contact_email: "someone@example.com",
      billing_contact_type: "family",
      payer_email: "other@example.com",
    };
    const r = resolveBillingRecipient(profile, MC_LONG_TERM);
    expect(r.email).toBe("billing@mastercareplan.com");
    expect(r.source).toBe("payer_alias");
    expect(r.locked).toBe(true);
    expect(r.label).toBe("Billed to MasterCare Long-Term");
  });

  it("falls to the profile contact email when the alias has no invoice_email", () => {
    const profile = {
      payer_alias_id: PRIVATE_PAY.id,
      billing_contact_email: "daughter@example.com",
      billing_contact_type: "family",
      payer_email: "ignored@example.com",
    };
    const r = resolveBillingRecipient(profile, PRIVATE_PAY);
    expect(r).toEqual({
      email: "daughter@example.com",
      source: "profile_contact",
      label: "Billed to Family",
      locked: false,
    });
  });

  it("falls to payer_email when neither alias nor contact email is set", () => {
    const profile = { payer_alias_id: PRIVATE_PAY.id, billing_contact_email: "", payer_email: "payer@example.com" };
    const r = resolveBillingRecipient(profile, PRIVATE_PAY);
    expect(r.email).toBe("payer@example.com");
    expect(r.source).toBe("profile_payer");
    expect(r.locked).toBe(false);
  });

  it("returns source 'none' when nothing is set anywhere", () => {
    const r = resolveBillingRecipient({ payer_alias_id: PRIVATE_PAY.id }, PRIVATE_PAY);
    expect(r).toEqual({ email: null, source: "none", label: null, locked: false });
  });

  it("treats blank / whitespace alias email as unset, and tolerates a missing alias", () => {
    expect(resolveBillingRecipient({ payer_email: "p@x.com" }, { alias: "X", invoice_email: "   " }).source).toBe("profile_payer");
    expect(resolveBillingRecipient({ payer_email: "p@x.com" }, null).source).toBe("profile_payer");
    expect(resolveBillingRecipient(null, undefined).source).toBe("none");
  });

  it("trims the resolved address", () => {
    expect(resolveBillingRecipient({}, { alias: "A", invoice_email: "  a@b.com " }).email).toBe("a@b.com");
    expect(resolveBillingRecipient({ billing_contact_email: " c@d.com " }, null).email).toBe("c@d.com");
  });
});

describe("contactTypeLabel", () => {
  it("maps known types and falls back to Billing Contact", () => {
    expect(contactTypeLabel("fiduciary")).toBe("Fiduciary");
    expect(contactTypeLabel("payee_service")).toBe("Payee Service");
    expect(contactTypeLabel("resident")).toBe("Resident");
    expect(contactTypeLabel(null)).toBe("Billing Contact");
    expect(contactTypeLabel("other")).toBe("Billing Contact");
  });
});
