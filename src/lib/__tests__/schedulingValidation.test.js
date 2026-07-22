import { describe, it, expect } from "vitest";
import { computeDoublePayWarnings, workedAtLlc } from "@/lib/schedulingValidation";

const facById = {
  fA1: { id: "fA1", llc_id: "LLC-0001" }, // LLC 1, home A
  fA2: { id: "fA2", llc_id: "LLC-0001" }, // LLC 1, home B (same LLC as A1)
  fB1: { id: "fB1", llc_id: "LLC-0002" }, // LLC 2
};

const row = (staff_id, facility_id, service_date) => ({ staff_id, facility_id, service_date });

describe("computeDoublePayWarnings", () => {
  it("flags the same staff in two homes of the SAME LLC on the SAME day", () => {
    const { gridSet, byDate } = computeDoublePayWarnings(
      [row("s1", "fA1", "2026-07-11"), row("s1", "fA2", "2026-07-11")],
      facById,
    );
    expect(gridSet.has("s1|2026-07-11")).toBe(true);
    expect(byDate["2026-07-11"].has("s1")).toBe(true);
  });

  it("does NOT flag the same staff across DIFFERENT LLCs on the same day", () => {
    const { gridSet } = computeDoublePayWarnings(
      [row("s1", "fA1", "2026-07-11"), row("s1", "fB1", "2026-07-11")],
      facById,
    );
    expect(gridSet.size).toBe(0);
  });

  it("does NOT flag the same staff, same LLC, on DIFFERENT days", () => {
    const { gridSet } = computeDoublePayWarnings(
      [row("s1", "fA1", "2026-07-11"), row("s1", "fA2", "2026-07-12")],
      facById,
    );
    expect(gridSet.size).toBe(0);
  });

  it("does NOT flag two slots at the SAME home (one facility, not two)", () => {
    const { gridSet } = computeDoublePayWarnings(
      [row("s1", "fA1", "2026-07-11"), row("s1", "fA1", "2026-07-11")],
      facById,
    );
    expect(gridSet.size).toBe(0);
  });

  it("ignores unlinked rows (null staff_id) and unknown facilities", () => {
    const { gridSet } = computeDoublePayWarnings(
      [row(null, "fA1", "2026-07-11"), row("s1", "fZ9", "2026-07-11")],
      facById,
    );
    expect(gridSet.size).toBe(0);
  });

  it("flags different staff independently", () => {
    const { gridSet } = computeDoublePayWarnings(
      [
        row("s1", "fA1", "2026-07-11"),
        row("s1", "fA2", "2026-07-11"),
        row("s2", "fA1", "2026-07-11"),
        row("s2", "fB1", "2026-07-11"),
      ],
      facById,
    );
    expect(gridSet.has("s1|2026-07-11")).toBe(true);
    expect(gridSet.has("s2|2026-07-11")).toBe(false);
  });
});

describe("workedAtLlc", () => {
  it("extracts the LLC code from a worked_at string", () => {
    expect(workedAtLlc("H20 (LLC-0001)")).toBe("LLC-0001");
  });
  it("returns null when no LLC is present", () => {
    expect(workedAtLlc("H20")).toBe(null);
    expect(workedAtLlc(null)).toBe(null);
  });
});
