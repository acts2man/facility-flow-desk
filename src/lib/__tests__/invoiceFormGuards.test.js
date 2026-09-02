import { describe, it, expect } from "vitest";
import {
  PNI_CATEGORY_TERMS,
  matchPniTerms,
  detectPniCategory,
  validateInvoicePeriod,
  friendlyInvoiceSaveError,
  pniPurchaseHandoffUrl,
} from "../invoiceFormGuards";

// The 2026-08-27 incident: a $150 "Transportation to the DMV" charge was saved
// as a billable invoice and emailed to a conservator. The advisory must fire on
// exactly that text — and must not fire on words that merely contain a term.
describe("matchPniTerms", () => {
  it("matches the incident description, case-insensitively", () => {
    expect(matchPniTerms("Transportation to the DMV")).toEqual(["transportation", "dmv"]);
    expect(matchPniTerms("uber ride to appointment")).toEqual(["uber", "ride"]);
  });

  it("matches on whole words only", () => {
    expect(matchPniTerms("seafood platter")).toEqual([]);
    expect(matchPniTerms("pride month decorations")).toEqual([]);
    expect(matchPniTerms("transported")).toEqual([]);
  });

  it("matches multi-word phrases across any whitespace", () => {
    expect(matchPniTerms("Personal   Supplies")).toEqual(["personal supplies"]);
  });

  it("de-duplicates repeats and handles empty input", () => {
    expect(matchPniTerms("Uber, then another uber")).toEqual(["uber"]);
    expect(matchPniTerms("")).toEqual([]);
    expect(matchPniTerms(null)).toEqual([]);
  });

  it("is stateless across calls (the /g pattern is module-level)", () => {
    expect(matchPniTerms("haircut")).toEqual(["haircut"]);
    expect(matchPniTerms("haircut")).toEqual(["haircut"]);
  });

  it("covers every configured term", () => {
    for (const term of PNI_CATEGORY_TERMS) {
      expect(matchPniTerms(`charge for ${term} today`)).toContain(term.toLowerCase());
    }
  });
});

describe("detectPniCategory", () => {
  it("flags a matching line and reports its amount for the PNI hand-off", () => {
    const res = detectPniCategory({
      lines: [
        { description: "Room and board", amount: "4500" },
        { description: "Transportation to the DMV", amount: "150" },
      ],
    });
    expect(res.matched).toBe(true);
    expect(res.terms).toEqual(["transportation", "dmv"]);
    expect(res.lineIndexes).toEqual([1]);
    expect(res.amount).toBe(150);
    expect(res.description).toBe("Transportation to the DMV");
  });

  it("sums multiple matching lines and ignores non-matching ones", () => {
    const res = detectPniCategory({
      lines: [
        { description: "Haircut", amount: "25" },
        { description: "Care service", amount: "1000" },
        { description: "Groceries", amount: "40.50" },
      ],
    });
    expect(res.amount).toBe(65.5);
    expect(res.lineIndexes).toEqual([0, 2]);
    expect(res.description).toBe("Haircut; Groceries");
  });

  it("also scans the free-text description", () => {
    const res = detectPniCategory({ description: "Reimburse Lyft fare", lines: [] });
    expect(res.matched).toBe(true);
    expect(res.terms).toContain("lyft");
    expect(res.amount).toBe(0);
  });

  it("stays quiet on an ordinary care invoice", () => {
    const res = detectPniCategory({
      description: "August care",
      lines: [{ description: "Monthly room and board", amount: "4500" }],
    });
    expect(res.matched).toBe(false);
    expect(res.terms).toEqual([]);
  });

  it("tolerates missing input", () => {
    expect(detectPniCategory().matched).toBe(false);
    expect(detectPniCategory({ lines: [null, { amount: "5" }] }).matched).toBe(false);
  });
});

describe("validateInvoicePeriod", () => {
  it("requires both period dates on a non-void invoice", () => {
    const res = validateInvoicePeriod({ period_start: "", period_end: "", status: "open" });
    expect(res.valid).toBe(false);
    expect(res.periodStartError).toBeTruthy();
    expect(res.periodEndError).toBeTruthy();
    expect(res.message).toBe(res.periodStartError);
  });

  it("flags a missing end date on its own", () => {
    const res = validateInvoicePeriod({ period_start: "2026-08-01", period_end: "", status: "open" });
    expect(res.valid).toBe(false);
    expect(res.periodStartError).toBeNull();
    expect(res.periodEndError).toBeTruthy();
  });

  it("rejects a period that runs backwards", () => {
    const res = validateInvoicePeriod({ period_start: "2026-08-31", period_end: "2026-08-01", status: "open" });
    expect(res.valid).toBe(false);
    expect(res.periodEndError).toMatch(/on or after/i);
  });

  it("accepts a single-day period and a normal month", () => {
    expect(validateInvoicePeriod({ period_start: "2026-08-01", period_end: "2026-08-01", status: "open" }).valid).toBe(true);
    expect(validateInvoicePeriod({ period_start: "2026-08-01", period_end: "2026-08-31", status: "draft" }).valid).toBe(true);
  });

  it("exempts void invoices", () => {
    const res = validateInvoicePeriod({ period_start: "", period_end: "", status: "void" });
    expect(res.valid).toBe(true);
    expect(res.exempt).toBe(true);
  });

  it("treats a missing status as billable", () => {
    expect(validateInvoicePeriod({ period_start: "", period_end: "" }).valid).toBe(false);
    expect(validateInvoicePeriod().valid).toBe(false);
  });
});

describe("friendlyInvoiceSaveError", () => {
  it("translates the DB period trigger instead of surfacing raw Postgres text", () => {
    const err = new Error('new row for relation "accounting_invoice" violates trigger "invoice_import_integrity"');
    expect(friendlyInvoiceSaveError(err)).toMatch(/needs a billing period/i);
  });

  it("translates a period column named in the server error body", () => {
    const err = { response: { data: { error: "null value in column period_start violates not-null constraint" } } };
    expect(friendlyInvoiceSaveError(err)).toMatch(/needs a billing period/i);
  });

  it("passes other errors through unchanged, preferring the server body", () => {
    expect(friendlyInvoiceSaveError(new Error("Payer alias missing"))).toBe("Payer alias missing");
    expect(
      friendlyInvoiceSaveError({ response: { data: { error: "Duplicate invoice number" } }, message: "Request failed with status code 400" })
    ).toBe("Duplicate invoice number");
  });

  it("never returns an empty string", () => {
    expect(friendlyInvoiceSaveError({})).toBeTruthy();
  });
});

describe("pniPurchaseHandoffUrl", () => {
  it("builds a PNI-tab deep link carrying the prefill", () => {
    const url = pniPurchaseHandoffUrl("res-1", { amount: 150, date: "2026-08-27", description: "Transportation to the DMV" });
    expect(url.startsWith("/residents/res-1?")).toBe(true);
    const qs = new URLSearchParams(url.split("?")[1]);
    expect(qs.get("tab")).toBe("billing");
    expect(qs.get("sub")).toBe("pni");
    expect(qs.get("pni_new")).toBe("purchase");
    expect(qs.get("pni_amount")).toBe("150");
    expect(qs.get("pni_date")).toBe("2026-08-27");
    expect(qs.get("pni_description")).toBe("Transportation to the DMV");
  });

  it("omits an absent or zero amount", () => {
    const qs = new URLSearchParams(pniPurchaseHandoffUrl("res-1", { amount: 0 }).split("?")[1]);
    expect(qs.has("pni_amount")).toBe(false);
    expect(qs.get("pni_new")).toBe("purchase");
  });
});
