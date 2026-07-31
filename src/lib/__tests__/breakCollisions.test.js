import { describe, it, expect } from "vitest";
import { breakCollisions } from "@/lib/breakStagger";

// A schedule_assignment row carrying auto/manual break windows (Postgres `time`
// values are "HH:MM:SS"; the helper also accepts "HH:MM").
const row = (staff_id, breaks) => ({
  staff_id,
  source_name: null,
  break_1_start: breaks[0]?.[0] ?? null, break_1_end: breaks[0]?.[1] ?? null,
  break_2_start: breaks[1]?.[0] ?? null, break_2_end: breaks[1]?.[1] ?? null,
  break_3_start: breaks[2]?.[0] ?? null, break_3_end: breaks[2]?.[1] ?? null,
});

const staffById = { s2: { name: "Bianca Ruiz" } };

describe("breakCollisions", () => {
  it("returns no hits when the proposed windows sit between another caregiver's breaks", () => {
    // Other caregiver on the 2-caregiver pattern's slot 2.
    const other = row("s2", [["09:30:00", "10:30:00"], ["14:00:00", "15:00:00"], ["18:00:00", "19:00:00"]]);
    // Proposed = slot 1 pattern, fully staggered against slot 2.
    const proposed = [
      { start: "08:30", end: "09:30" },
      { start: "13:00", end: "14:00" },
      { start: "17:00", end: "18:00" },
    ];
    expect(breakCollisions(proposed, [other], staffById)).toEqual([]);
  });

  it("detects an overlap and names the conflicting caregiver + window", () => {
    const other = row("s2", [["09:30:00", "10:30:00"], ["14:00:00", "15:00:00"], ["18:00:00", "19:00:00"]]);
    // Proposed first break 09:00–10:00 overlaps other's 09:30–10:30.
    const proposed = [{ start: "09:00", end: "10:00" }];
    const hits = breakCollisions(proposed, [other], staffById);
    expect(hits.length).toBe(1);
    expect(hits[0].name).toBe("Bianca Ruiz");
    expect(hits[0].window).toBe("9:00–10:00");
    expect(hits[0].otherWindow).toBe("9:30–10:30");
  });

  it("treats touching-but-not-overlapping windows as safe (half-open intervals)", () => {
    const other = row("s2", [["10:00:00", "11:00:00"]]);
    const proposed = [{ start: "09:00", end: "10:00" }]; // ends exactly when other starts
    expect(breakCollisions(proposed, [other], staffById)).toEqual([]);
  });

  it("ignores half/empty windows on either side", () => {
    const other = row("s2", [["09:30:00", null]]); // half window → dropped
    const proposed = [{ start: "09:00", end: "10:00" }, { start: "", end: "" }];
    expect(breakCollisions(proposed, [other], staffById)).toEqual([]);
  });

  it("falls back to source_name / a generic label when the caregiver is unlinked", () => {
    const other = { staff_id: null, source_name: "Temp Aide", break_1_start: "09:00:00", break_1_end: "10:00:00" };
    const hits = breakCollisions([{ start: "09:30", end: "10:30" }], [other], staffById);
    expect(hits[0].name).toBe("Temp Aide");
  });
});
