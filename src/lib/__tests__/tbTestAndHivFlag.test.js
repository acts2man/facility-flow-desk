import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { tbExpirationStatus, tbFormError, tbSortedRecords } from "@/lib/tbTest";
import { getFlagColorClass, STANDARD_HEALTH_FLAG_NAMES } from "@/lib/healthFlags";

const sql = fs.readFileSync("supabase/migrations/20261223143900_resident_tb_test_and_hiv_flag.sql", "utf8").replace(/--.*$/gm, "");

describe("TB test rules", () => {
  it("classifies expiry", () => {
    expect(tbExpirationStatus({ expiration_date: "2026-12-21" }, "2026-12-22").label).toBe("Expired");
    expect(tbExpirationStatus({ expiration_date: "2027-01-10" }, "2026-12-22").label).toBe("Expiring Soon");
    expect(tbExpirationStatus({ expiration_date: "2027-06-01" }, "2026-12-22").label).toBe("Current");
    expect(tbExpirationStatus(null, "2026-12-22")).toBeNull();
  });
  it("validates the form", () => {
    expect(tbFormError({ test_date: "2026-12-01", expiration_date: "2027-12-01", result: "pass" })).toBeNull();
    expect(tbFormError({ test_date: "2026-12-01", expiration_date: "2026-11-01", result: "pass" })).toMatch(/before/);
    expect(tbFormError({ test_date: "2026-12-01", expiration_date: "2027-12-01", result: "" })).toMatch(/positive or negative/);
  });
  it("sorts newest test first", () => {
    expect(tbSortedRecords([{ id: 1, test_date: "2025-01-01" }, { id: 2, test_date: "2026-01-01" }])[0].id).toBe(2);
  });
});

describe("migration", () => {
  it("locks the TB table like the LIC tables, no delete, no anon", () => {
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on public\.tb_test_record from public, anon/);
    expect(sql).not.toMatch(/for delete/);
    expect(sql.match(/can_open_resident_records/g).length).toBeGreaterThanOrEqual(4);
  });
  it("hides HIV/AIDS rows behind the sensitive-data gate on both tables", () => {
    expect(sql).toMatch(/hiv_aids_flag_gate on public\.health_flag as restrictive/);
    expect(sql).toMatch(/hiv_aids_flag_gate on public\.resident_health_flag as restrictive/);
    expect(sql.match(/can_manage_sensitive_resident_data/g).length).toBe(4);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});

describe("flag catalog", () => {
  it("has a color for HIV/AIDS", () => {
    expect(STANDARD_HEALTH_FLAG_NAMES).toContain("HIV/AIDS");
    expect(getFlagColorClass("HIV/AIDS")).toContain("rose");
  });
});

import { tbResultLabel, tbOneYearLater } from "@/lib/tbTest";
describe("TB labels and yearly renewal", () => {
  it("says Negative / Positive and adds a year", () => {
    expect(tbResultLabel("pass")).toBe("Negative");
    expect(tbResultLabel("fail")).toBe("Positive");
    expect(tbOneYearLater("2026-12-22")).toBe("2027-12-22");
    expect(tbOneYearLater("2024-02-29")).toBe("2025-02-28");
    expect(tbOneYearLater("")).toBe("");
  });
});

describe("every catalog health flag has its own color", () => {
  it("gives each standard flag a distinct background", async () => {
    const { STANDARD_HEALTH_FLAGS } = await import("@/lib/healthFlags");
    const bgs = STANDARD_HEALTH_FLAGS.map((f) => f.bg);
    expect(new Set(bgs).size).toBe(bgs.length);
    expect(getFlagColorClass("Mild Cognitive")).toContain("fuchsia");
  });
});
