// Scan pre-answers the civil penalty only when the report states one (decision 2026-12-30), and LR01 folds into P34.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { penaltyFromReport } from "@/lib/facilityVisits";
import { parseVisitReportRead, READ_INSTRUCTIONS } from "../../../supabase/functions/_shared/visitReportRead.ts";

const ROOT = path.resolve(__dirname, "../../..");
const read = (o) => parseVisitReportRead(JSON.stringify({ is_visit_report: true, confidence: "high", citations: [], ...o }));
const blank = { imposed: "", amount: "", due_date: "", notes: "" };

describe("civil penalty from a scanned report", () => {
  it("reads a stated penalty with amount and due date", () => {
    const r = read({ civil_penalty: { stated: true, amount: "$1,250.00", due_date: "2027-01-15" } });
    expect(r.civilPenalty).toEqual({ amount: "1,250.00", dueDate: "2027-01-15" });
  });
  it("no penalty, missing, or junk gives nothing (never a guessed No)", () => {
    expect(read({ civil_penalty: { stated: false, amount: "500" } }).civilPenalty).toBeNull();
    expect(read({}).civilPenalty).toBeNull();
    expect(read({ civil_penalty: "yes" }).civilPenalty).toBeNull();
    expect(read({ civil_penalty: { stated: "true" } }).civilPenalty).toBeNull();
    expect(read({ civil_penalty: { stated: true, amount: "five hundred", due_date: "2027-02-30" } }).civilPenalty)
      .toEqual({ amount: null, dueDate: null });
  });
  it("fills Yes only on an unanswered licensing visit", () => {
    const r = read({ civil_penalty: { stated: true, amount: "1,250.00", due_date: "2027-01-15" } });
    expect(penaltyFromReport(blank, r, "licensing")).toEqual({ imposed: "yes", amount: "1250.00", due_date: "2027-01-15", notes: "" });
    expect(penaltyFromReport(blank, r, "ombudsman")).toBeNull();
    expect(penaltyFromReport({ ...blank, imposed: "no" }, r, "licensing")).toBeNull();
    expect(penaltyFromReport({ ...blank, imposed: "yes", amount: "300" }, r, "licensing")).toBeNull();
    expect(penaltyFromReport(blank, read({}), "licensing")).toBeNull();
    expect(penaltyFromReport(blank, { isReport: false, civilPenalty: { amount: "1" } }, "licensing")).toBeNull();
  });
  it("keeps typed amount / date; leaves blanks blank when the report shows none", () => {
    const r = read({ civil_penalty: { stated: true, amount: null, due_date: null } });
    expect(penaltyFromReport({ ...blank, amount: "" }, r, "licensing")).toEqual({ imposed: "yes", amount: "", due_date: "", notes: "" });
  });
  it("tells the model to say stated only when the report itself states it", () => {
    expect(READ_INSTRUCTIONS).toMatch(/"civil_penalty": \{ "stated": boolean/);
    expect(READ_INSTRUCTIONS).toMatch(/stated is true ONLY when the report itself says a civil penalty/);
  });
  it("the dialog shows the scan note and never saves by itself", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/components/carehome/FacilityVisitsTab.jsx"), "utf8");
    expect(src).toMatch(/penaltyFromReport\(pen, r\.read, out\.form\.visit_agency\)/);
    expect(src).toMatch(/Filled from the scanned report/);
    expect(src).toMatch(/Nothing is saved until you press Save/);
  });
});

describe("LR01 folds into P34", () => {
  const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261231001500_walkthrough_lr01_into_p34.sql"), "utf8");
  it("turns LR01 off, never deletes it, and moves its examples into P34", () => {
    expect(sql).toMatch(/update public\.walkthrough_item set active = false, updated_at = now\(\) where code = 'LR01' and active;/);
    expect(sql).toMatch(/where code = 'P34';/);
    expect(sql).toMatch(/couches, TV, tables, lamps, blinds or curtains/);
    expect(sql).not.toMatch(/\bdelete\s+from\b|\bdrop\b/i);
  });
});
