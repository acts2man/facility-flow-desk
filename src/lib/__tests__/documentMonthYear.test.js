import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  MONTH_OPTIONS,
  yearOptions,
  toMonthYearDate,
  fromMonthYearDate,
  formatMonthYear,
  resolveMonthYear,
} from "@/lib/documentMonthYear";

describe("documentMonthYear", () => {
  it("offers 12 months with zero-padded values", () => {
    expect(MONTH_OPTIONS).toHaveLength(12);
    expect(MONTH_OPTIONS[0]).toEqual({ value: "01", label: "January" });
    expect(MONTH_OPTIONS[11]).toEqual({ value: "12", label: "December" });
  });

  it("lists years newest first, from next year back", () => {
    const ys = yearOptions(2026, 2);
    expect(ys).toEqual(["2027", "2026", "2025", "2024"]);
  });

  it("builds the first-of-month date", () => {
    expect(toMonthYearDate("10", "2026")).toBe("2026-10-01");
    expect(toMonthYearDate("1", "2026")).toBeNull();
    expect(toMonthYearDate("13", "2026")).toBeNull();
    expect(toMonthYearDate("10", "26")).toBeNull();
    expect(toMonthYearDate("", "")).toBeNull();
  });

  it("reads a stored date back into picker parts", () => {
    expect(fromMonthYearDate("2026-10-01")).toEqual({ month: "10", year: "2026" });
    expect(fromMonthYearDate("2026-02-01T00:00:00+00:00")).toEqual({ month: "02", year: "2026" });
    expect(fromMonthYearDate(null)).toEqual({ month: "", year: "" });
    expect(fromMonthYearDate("garbage")).toEqual({ month: "", year: "" });
  });

  it("formats as 'Mon YYYY' with no timezone shift", () => {
    expect(formatMonthYear("2026-10-01")).toBe("Oct 2026");
    expect(formatMonthYear("2027-01-01")).toBe("Jan 2027");
    expect(formatMonthYear("2026-12-01")).toBe("Dec 2026");
    expect(formatMonthYear(null)).toBe("");
    expect(formatMonthYear("")).toBe("");
  });

  describe("resolveMonthYear", () => {
    it("upload (required): both needed", () => {
      expect(resolveMonthYear("", "", { required: true }).ok).toBe(false);
      expect(resolveMonthYear("10", "", { required: true }).ok).toBe(false);
      expect(resolveMonthYear("", "2026", { required: true }).ok).toBe(false);
      expect(resolveMonthYear("10", "2026", { required: true })).toEqual({ ok: true, value: "2026-10-01", error: null });
    });

    it("edit (optional): both or neither, never one", () => {
      expect(resolveMonthYear("", "", { required: false })).toEqual({ ok: true, value: null, error: null });
      expect(resolveMonthYear("10", "", { required: false }).ok).toBe(false);
      expect(resolveMonthYear("", "2026", { required: false }).ok).toBe(false);
      expect(resolveMonthYear("03", "2025", { required: false }).value).toBe("2025-03-01");
    });
  });

  it("migration adds a nullable column with a first-of-month CHECK and no backfill", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const file = readdirSync(dir).find((f) => f.endsWith("_resident_document_month_year.sql"));
    expect(file).toBeTruthy();
    const sql = readFileSync(join(dir, file), "utf8").replace(/--.*$/gm, "");
    expect(sql).toMatch(/add column if not exists document_month_year date;/);
    expect(sql).not.toMatch(/not null/i);
    expect(sql).toMatch(/document_month_year is null or extract\(day from document_month_year\) = 1/);
    expect(sql).not.toMatch(/\bupdate\s+public\.resident_document\b/i);
  });
});
