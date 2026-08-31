import { describe, it, expect } from "vitest";
import {
  BILLING_FLAG_COLORS,
  getBillingFlagChipClass,
  getBillingFlagSoftClass,
  getBillingFlagSwatchClass,
  makeResidentFlagComparator,
} from "@/lib/billingFlags";

describe("billing-flag colors", () => {
  // The whole point of keying on the color COLUMN: a flag an admin creates in
  // Settings must render in its chosen color, not fall through to gray the way
  // a name-keyed map (healthFlags.js) does.
  it("covers every color token the billing_flag table uses today", () => {
    for (const token of ["emerald", "teal", "blue", "purple", "red", "orange", "amber", "green", "slate"]) {
      expect(BILLING_FLAG_COLORS).toContain(token);
      expect(getBillingFlagChipClass(token)).not.toContain("bg-gray-400");
      expect(getBillingFlagSwatchClass(token)).not.toBe("bg-gray-400");
    }
  });

  it("falls back to gray for an unknown, null or undefined token", () => {
    expect(getBillingFlagChipClass("chartreuse")).toContain("bg-gray-400");
    expect(getBillingFlagChipClass(null)).toContain("bg-gray-400");
    expect(getBillingFlagChipClass(undefined)).toContain("bg-gray-400");
    expect(getBillingFlagSoftClass("chartreuse")).toContain("bg-gray-50");
  });

  it("returns a background and a text class for every chip token", () => {
    for (const token of BILLING_FLAG_COLORS) {
      const cls = getBillingFlagChipClass(token);
      expect(cls).toMatch(/\bbg-/);
      expect(cls).toMatch(/\btext-/);
    }
  });
});

describe("makeResidentFlagComparator", () => {
  const groupByKey = {
    payment_method: { key: "payment_method", sort_order: 10 },
    who_pays: { key: "who_pays", sort_order: 30 },
    custom: { key: "custom", sort_order: 90 },
  };
  const flagById = {
    f_check: { id: "f_check", name: "Check Mailed", group_key: "payment_method", sort_order: 14 },
    f_cash: { id: "f_cash", name: "Cash", group_key: "payment_method", sort_order: 18 },
    f_ceps: { id: "f_ceps", name: "CEPS", group_key: "who_pays", sort_order: 10 },
    f_note: { id: "f_note", name: "Run ACH on the 3rd", group_key: "custom", sort_order: 100 },
  };
  const rbf = (id) => ({ id: `r_${id}`, billing_flag_id: id });

  it("orders by group sort_order, then flag sort_order", () => {
    const rows = [rbf("f_note"), rbf("f_cash"), rbf("f_ceps"), rbf("f_check")];
    const ordered = [...rows].sort(makeResidentFlagComparator(flagById, groupByKey));
    expect(ordered.map(r => r.billing_flag_id)).toEqual(["f_check", "f_cash", "f_ceps", "f_note"]);
  });

  it("sorts a row whose catalog entry is missing to the end instead of throwing", () => {
    const orphan = { id: "r_gone", billing_flag_id: "f_deleted", billing_flag_name: "Gone", group_key: "custom" };
    const rows = [orphan, rbf("f_ceps"), rbf("f_check")];
    const ordered = [...rows].sort(makeResidentFlagComparator(flagById, groupByKey));
    expect(ordered.map(r => r.id)).toEqual(["r_f_check", "r_f_ceps", "r_gone"]);
  });

  it("breaks a sort_order tie by name", () => {
    const tied = {
      a: { id: "a", name: "Zebra", group_key: "custom", sort_order: 100 },
      b: { id: "b", name: "Alpha", group_key: "custom", sort_order: 100 },
    };
    const ordered = [rbf("a"), rbf("b")].sort(makeResidentFlagComparator(tied, groupByKey));
    expect(ordered.map(r => r.billing_flag_id)).toEqual(["b", "a"]);
  });
});
