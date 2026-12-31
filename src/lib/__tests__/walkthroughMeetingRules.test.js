// Walkthrough rules from the 2026-12-29 overseer meetings: outlets visual only, photo on every problem except documents,
// linen and repositioning hints. Pins the migration text (data rows; the screen reads photo_requirement from the item).
import { describe, it, expect } from "vitest";
import fs from "node:fs";

const SQL = fs.readFileSync("supabase/migrations/20270103131700_walkthrough_meeting_rules.sql", "utf8");

describe("walkthrough meeting rules (20270103131700)", () => {
  it("turns off the GFCI test items and makes outlets a visual check", () => {
    expect(SQL).toMatch(/set active = false, updated_at = now\(\)\s+where code in \('BA08', 'RX12'\) and active;/);
    expect(SQL).toMatch(/where code = 'KD05';/);
    for (const c of ["B0114", "B1014", "HW06", "LR05", "L205"]) expect(SQL).toContain(`'${c}'`);
    expect(SQL).toContain("Visual check only");
  });
  it("needs a photo on every problem except documents, files and people", () => {
    expect(SQL).toMatch(/set photo_requirement = 'required_if_problem'[\s\S]*where photo_requirement = 'optional'\s+and section not in \('forms', 'compliance', 'resident_care', 'resident_check'\);/);
  });
  it("adds fitted and flat sheets to the bed list and the MAR to repositioning", () => {
    expect(SQL).toContain("a fitted sheet, a flat sheet, a mattress cover");
    expect(SQL).toMatch(/recorded on the resident''s MAR[\s\S]*where code = 'R10';/);
  });
  it("changes only the walkthrough line of the monthly filter task", () => {
    expect(SQL).toContain("'Smoke alarms, outlets and exit chimes are checked on the weekly walkthrough, not here. '");
    expect(SQL).not.toMatch(/reset-button \(GFCI\) outlets and exit chimes/);
    expect(SQL).toContain("revoke all on function public.generate_overseer_filter_tasks(boolean, date) from public, anon, authenticated;");
    expect(SQL).not.toMatch(/\b(delete from|drop table|truncate)\b/i);
  });
});
