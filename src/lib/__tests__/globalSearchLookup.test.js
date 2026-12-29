import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";
import { digitsOf, isPhoneQuery, phonePattern, phoneMatches, safeText, lookupWanted, mergeById } from "@/lib/globalSearchLookup";

describe("global search lookup rules", () => {
  it("recognizes phone-looking text and ignores punctuation", () => {
    expect(isPhoneQuery("916-555-1234")).toBe(true);
    expect(isPhoneQuery("(916) 555")).toBe(true);
    expect(isPhoneQuery("916")).toBe(true);
    expect(isPhoneQuery("55")).toBe(false);
    expect(isPhoneQuery("INV-12345")).toBe(false);
    expect(digitsOf("(916) 555-1234")).toBe("9165551234");
  });
  it("matches a phone typed any way against a phone stored any way", () => {
    expect(phoneMatches("(916) 555-1234", "916555")).toBe(true);
    expect(phoneMatches("916.555.1234", "555-1234")).toBe(true);
    expect(phoneMatches("916-555-9999", "555-1234")).toBe(false);
    expect(phoneMatches(null, "5551234")).toBe(false);
    expect(phoneMatches("916-555-0142", "+1 916.555.0142")).toBe(true);
  });
  it("builds an in-order digit pattern", () => {
    expect(phonePattern("916-5")).toBe("%9%1%6%5%");
  });
  it("strips characters that could break the database filter", () => {
    expect(safeText("a,b(c)%_*'\"d")).toBe("a b c d");
  });
  it("waits for enough characters", () => {
    expect(lookupWanted("a")).toBe(false);
    expect(lookupWanted("ab")).toBe(true);
    expect(lookupWanted("12")).toBe(false);
    expect(lookupWanted("123")).toBe(true);
  });
  it("merges by id, first wins", () => {
    expect(mergeById([{ id: 1, a: 1 }], [{ id: 1, a: 2 }, { id: 2 }])).toEqual([{ id: 1, a: 1 }, { id: 2 }]);
  });
});

describe("global search lookups follow page access", () => {
  const hook = readFileSync("src/hooks/useGlobalSearch.js", "utf8");
  const api = readFileSync("src/lib/globalSearchLookupApi.js", "utf8");

  it("each lookup is only asked for when the role can open the matching page", () => {
    expect(hook).toMatch(/wantChecks = canSearchEntity\("\/check-register"\)/);
    expect(hook).toMatch(/wantBillingContacts = canSearchEntity\("\/billing-contacts"\)/);
    expect(hook).toMatch(/lookupOpts\("invoices", lookupInvoices, wantInvoices\)/);
    expect(hook).toMatch(/lookupOpts\("payments", lookupPayments, wantPayments\)/);
    expect(hook).toMatch(/lookupOpts\("parties", lookupResidentParties, wantResidents\)/);
    expect(hook).toMatch(/lookupOpts\("contacts", lookupResidentContacts, wantResidents\)/);
  });
  it("resident-linked hits are home-scoped like the rest of the search", () => {
    expect(hook).toMatch(/facilityAllowed\(getResidentFacilityId\(r\)\)/);
    expect(hook).toMatch(/!inv\.is_soft_deleted && facilityAllowed\(inv\.facility_id\)/);
  });
  it("never selects SSN, bank, PIN-locked or document columns", () => {
    const selected = [...api.matchAll(/\.select\("([^"]*)"/g)].map((m) => m[1]).join(",");
    expect(selected.length).toBeGreaterThan(0);
    for (const bad of ["ssn", "tax_id", "pin", "bank", "routing", "account_number", "attachment_urls", "pdf_url", "income"]) {
      expect(selected, bad).not.toContain(bad);
    }
  });
  it("only reads (no writes)", () => {
    expect(api).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(/);
  });
  it("seats that cannot open the pages cannot reach the lookups", () => {
    expect(canAccess("caregiver", "user", "/check-register", [], [])).toBe(false);
    expect(canAccess("caregiver", "user", "/billing-contacts", [], [])).toBe(false);
    expect(canAccess("placement_agent", "user", "/check-register", [], [])).toBe(false);
    expect(canAccess("accounting_manager", "user", "/check-register", [], [])).toBe(true);
  });
});
