import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { recordOnlyState, defaultReviewDate } from "../collectionsRecordOnly.js";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261216223000_collections_record_only.sql"), "utf8");

describe("bill for the record only", () => {
  it("reads the case columns", () => {
    expect(recordOnlyState({}, "2026-12-16").active).toBe(false);
    const s = recordOnlyState({ record_only_since: "2026-12-16", record_only_review_on: "2027-03-16", record_only_reason: "x" }, "2026-12-16");
    expect(s).toMatchObject({ active: true, reviewOn: "2027-03-16", reviewDue: false, reason: "x" });
    expect(recordOnlyState({ record_only_since: "2026-12-16", record_only_review_on: "2027-03-16" }, "2027-03-16").reviewDue).toBe(true);
  });
  it("defaults the review to three months out, clamped to month end", () => {
    expect(defaultReviewDate("2026-12-16")).toBe("2027-03-16");
    expect(defaultReviewDate("2026-11-30")).toBe("2027-02-28");
  });
  it("the queue rule stands the case down until the review date, before the arrangement rule", () => {
    const i = MIG.indexOf("record_only_review_on > v_as_of");
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(MIG.indexOf("from collection_payment_plan"));
  });
  it("touches no billing object and is gated", () => {
    expect(MIG).not.toMatch(/accounting_invoice|billing_profile|invoice_line_item/);
    expect(MIG).toMatch(/can_use_billing_money_tables\(\)/);
    expect(MIG).toMatch(/revoke all on function public\.collection_case_record_only\(uuid, text, text, date, boolean\) from public, anon/);
  });
});
