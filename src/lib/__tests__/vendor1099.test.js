import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
import { form1099Threshold, yearOf, vendorHasW9, projectVendor1099 } from "../vendor1099";

describe("vendor 1099 helpers", () => {
  it("threshold mirrors form_1099_threshold: $600 through 2025, $2,000 from 2026", () => {
    expect(form1099Threshold(2025)).toBe(600);
    expect(form1099Threshold(2026)).toBe(2000);
    expect(form1099Threshold(2031)).toBe(2000);
    const sql = fs.readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/20261002194233_vendor_form_1099_type_and_report.sql"), "utf8");
    expect(sql).toMatch(/WHEN p_tax_year >= 2026 THEN 2000::numeric ELSE 600::numeric/);
  });

  it("yearOf reads the calendar year of a date string", () => {
    expect(yearOf("2026-10-20")).toBe(2026);
    expect(yearOf("")).toBeNull();
  });

  it("a W-9 counts when the box is ticked or one is uploaded", () => {
    expect(vendorHasW9({ w9_on_file: true })).toBe(true);
    expect(vendorHasW9({ w9_url: "w9/x.pdf" })).toBe(true);
    expect(vendorHasW9({ w9_on_file: false, w9_url: " " })).toBe(false);
  });

  it("crossing $2,000 with no W-9 needs a W-9 and will mark 1099 required", () => {
    const p = projectVendor1099({ ytd_total: 1950, threshold: 2000, has_w9: false, is_1099: false }, 200, 2026);
    expect(p).toMatchObject({ ytd: 1950, after: 2150, reaches: true, needsW9: true, willMarkRequired: true });
  });

  it("under the threshold: nothing to warn", () => {
    const p = projectVendor1099({ ytd_total: 500, threshold: 2000, has_w9: false, is_1099: false }, 200, 2026);
    expect(p).toMatchObject({ after: 700, reaches: false, needsW9: false, willMarkRequired: false });
  });

  it("W-9 on file and already required: no warning", () => {
    const p = projectVendor1099({ ytd_total: 5000, threshold: 2000, has_w9: true, is_1099: true }, 100, 2026);
    expect(p).toMatchObject({ reaches: true, needsW9: false, willMarkRequired: false });
  });

  it("form type 'none' never reaches the 1099 threshold", () => {
    const p = projectVendor1099({ ytd_total: 5000, threshold: 2000, has_w9: false, form_1099_type: "none" }, 100, 2026);
    expect(p.reaches).toBe(false);
    expect(p.needsW9).toBe(false);
  });

  it("no payments yet this year: ytd 0, threshold from the year", () => {
    const p = projectVendor1099(null, 2100, 2026);
    expect(p).toMatchObject({ known: false, ytd: 0, after: 2100, threshold: 2000, reaches: true, needsW9: true });
  });
});
