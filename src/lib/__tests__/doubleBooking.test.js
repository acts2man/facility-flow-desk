import { describe, it, expect } from "vitest";
import {
  intervalsOverlap,
  rowsOverlap,
  conflictingRowsFor,
  splitPartnersFor,
  classifyDay,
  isLinkedSplit,
  timesKnown,
  formatShiftWindow,
  describeSkippedDoubleBookings,
  describeSplitDays,
  doubleBookedOverrideNote,
  DOUBLE_BOOKING_KIND,
} from "@/lib/doubleBooking";

// Pacific instants written as the UTC strings the database stores. During PDT
// (UTC-7) a 07:00 PT start is 14:00Z and a 06:59 PT end the NEXT day is 13:59Z.
const pt = (dateISO, hh, mm = 0) => {
  const [Y, M, D] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(Y, M - 1, D, hh + 7, mm)).toISOString();
};
// The standard Sacramento live-in shift: 07:00 → 06:59 the NEXT day (23h59m).
const liveIn = (facility_id, dateISO, extra = {}) => ({
  facility_id,
  service_date: dateISO,
  shift_start: pt(dateISO, 7),
  shift_end: pt(dateISO, 24 + 6, 59),
  ...extra,
});
const window = (facility_id, dateISO, [sh, sm], [eh, em], extra = {}) => ({
  facility_id,
  service_date: dateISO,
  shift_start: pt(dateISO, sh, sm),
  shift_end: pt(dateISO, eh, em),
  ...extra,
});

describe("intervalsOverlap", () => {
  it("treats a clean handover as NOT overlapping (half-open interval)", () => {
    // One ends exactly when the next begins. A caregiver can do that.
    expect(intervalsOverlap(pt("2026-08-04", 7), pt("2026-08-04", 13), pt("2026-08-04", 13), pt("2026-08-05", 6, 59))).toBe(false);
  });

  it("treats any real intersection as overlapping", () => {
    expect(intervalsOverlap(pt("2026-08-04", 7), pt("2026-08-04", 14), pt("2026-08-04", 13), pt("2026-08-05", 6, 59))).toBe(true);
  });

  it("fails toward the warning when a bound is unknown", () => {
    // Nothing here can be PROVEN non-overlapping, and every consumer warns
    // rather than blocks, so the safe direction is to speak up.
    expect(intervalsOverlap(null, pt("2026-08-04", 13), pt("2026-08-04", 13), pt("2026-08-05", 6, 59))).toBe(true);
    expect(intervalsOverlap(pt("2026-08-04", 7), "not-a-date", pt("2026-08-04", 13), null)).toBe(true);
  });
});

describe("classifyDay — the live 8/22–9/4 shapes", () => {
  it("two IDENTICAL live-in shifts at two homes is OVERLAPPING (physically impossible)", () => {
    // 57 of the 59 conflicting days in the copied period are exactly this.
    const rows = [liveIn("h10", "2026-08-22"), liveIn("h11", "2026-08-22")];
    expect(classifyDay(rows)).toBe(DOUBLE_BOOKING_KIND.OVERLAPPING);
  });

  it("Corletta Hudson's Aug 4 pattern is a SPLIT DAY, not a double-booking", () => {
    // #8 07:00–13:00 then #10 13:33–06:59 next day. Real, and legitimate.
    const rows = [
      window("h8", "2026-08-04", [7, 0], [13, 0]),
      window("h10", "2026-08-04", [13, 33], [24 + 6, 59]),
    ];
    expect(classifyDay(rows)).toBe(DOUBLE_BOOKING_KIND.SPLIT);
  });

  it("three homes on one day is OVERLAPPING when any pair collides (Jone Tunidau)", () => {
    const rows = [
      window("h7", "2026-08-22", [7, 0], [13, 0]),     // clean handover to h10…
      window("h10", "2026-08-22", [13, 30], [18, 0]),  // …which then collides with h11
      window("h11", "2026-08-22", [17, 0], [24 + 6, 59]),
    ];
    expect(classifyDay(rows)).toBe(DOUBLE_BOOKING_KIND.OVERLAPPING);
  });

  it("says nothing about one home, however many rows are on it", () => {
    // Two slots at the SAME home is a co-worker arrangement, not a double-booking.
    expect(classifyDay([liveIn("h10", "2026-08-22"), liveIn("h10", "2026-08-22")])).toBe(null);
    expect(classifyDay([liveIn("h10", "2026-08-22")])).toBe(null);
    expect(classifyDay([])).toBe(null);
  });

  it("two rows on one date is not itself an error — the times decide, every time", () => {
    const split = [
      window("h1", "2026-08-22", [7, 0], [15, 0]),
      window("h2", "2026-08-22", [15, 0], [24 + 6, 59]),
    ];
    const clash = [
      window("h1", "2026-08-22", [7, 0], [15, 1]),
      window("h2", "2026-08-22", [15, 0], [24 + 6, 59]),
    ];
    expect(split).toHaveLength(clash.length); // identical row COUNT…
    expect(classifyDay(split)).toBe(DOUBLE_BOOKING_KIND.SPLIT);       // …opposite verdicts
    expect(classifyDay(clash)).toBe(DOUBLE_BOOKING_KIND.OVERLAPPING);
  });
});

describe("conflictingRowsFor / splitPartnersFor", () => {
  const day = [
    liveIn("h11", "2026-08-22", { id: "a1" }),
    window("h9", "2026-08-22", [19, 0], [24 + 6, 59], { id: "a2" }),
  ];

  it("returns the overlapping rows at OTHER homes", () => {
    const candidate = liveIn("h10", "2026-08-22");
    const clashes = conflictingRowsFor(candidate, day);
    expect(clashes.map((r) => r.id)).toEqual(["a1", "a2"]);
  });

  it("never conflicts with the same home (that is a second slot, not a clash)", () => {
    expect(conflictingRowsFor(liveIn("h11", "2026-08-22"), [day[0]])).toHaveLength(0);
  });

  it("excludes the row being rewritten, so a move can't clash with itself", () => {
    const moved = { ...day[0], facility_id: "h12" };
    expect(conflictingRowsFor(moved, day, "a1").map((r) => r.id)).toEqual(["a2"]);
  });

  it("a non-overlapping second home is a split partner, never a conflict", () => {
    const morning = window("h8", "2026-08-22", [7, 0], [13, 0]);
    const afternoon = [window("h10", "2026-08-22", [13, 33], [24 + 6, 59], { id: "b1" })];
    expect(conflictingRowsFor(morning, afternoon)).toHaveLength(0);
    expect(splitPartnersFor(morning, afternoon).map((r) => r.id)).toEqual(["b1"]);
  });
});

describe("isLinkedSplit / timesKnown", () => {
  it("recognises Corletta's linked pair", () => {
    const rows = [
      window("h8", "2026-08-04", [7, 0], [13, 0], { split_group_id: "g", is_pay_home: true }),
      window("h10", "2026-08-04", [13, 33], [24 + 6, 59], { split_group_id: "g" }),
    ];
    expect(isLinkedSplit(rows)).toBe(true);
    expect(timesKnown(rows)).toBe(true);
  });

  it("is false for a half-marked pair, and for two different groups", () => {
    const half = [
      window("h8", "2026-08-04", [7, 0], [13, 0], { split_group_id: "g" }),
      window("h10", "2026-08-04", [13, 33], [24 + 6, 59]),
    ];
    const two = [
      window("h8", "2026-08-04", [7, 0], [13, 0], { split_group_id: "g1" }),
      window("h10", "2026-08-04", [13, 33], [24 + 6, 59], { split_group_id: "g2" }),
    ];
    expect(isLinkedSplit(half)).toBe(false);
    expect(isLinkedSplit(two)).toBe(false);
  });

  it("timesKnown is false when any instant is missing", () => {
    expect(timesKnown([{ shift_start: null, shift_end: null }])).toBe(false);
    expect(timesKnown([liveIn("h1", "2026-08-22"), { shift_start: pt("2026-08-22", 7) }])).toBe(false);
  });
});

describe("formatShiftWindow", () => {
  it("names the next-day end, which is what makes a live-in clash obvious", () => {
    const r = liveIn("h10", "2026-08-22");
    expect(formatShiftWindow(r.shift_start, r.shift_end)).toBe("7:00 AM – 6:59 AM (next day)");
  });

  it("omits it for a same-day shift", () => {
    const r = window("h8", "2026-08-04", [7, 0], [13, 0]);
    expect(formatShiftWindow(r.shift_start, r.shift_end)).toBe("7:00 AM – 1:00 PM");
  });

  it("returns an empty string rather than 'Invalid Date' for a missing instant", () => {
    expect(formatShiftWindow(null, null)).toBe("");
  });
});

describe("the named report", () => {
  const HOMES = {
    h10: "#10 Golden Residence Senior Care II",
    h11: "#11 Loving Legacy Senior Care II",
  };
  const homeName = (id) => HOMES[id] || null;
  const nameFor = (r) => (r.staff_id === "s-jone" ? "Jone Tunidau" : null);

  it("names the caregiver, the day, and BOTH homes", () => {
    const lines = describeSkippedDoubleBookings(
      [{ staff_id: "s-jone", service_date: "2026-08-22", facility_id: "h10", againstFacilityIds: ["h11"] }],
      nameFor,
      homeName,
    );
    expect(lines).toEqual([
      "Jone Tunidau — Aug 22 — #10 Golden Residence Senior Care II skipped, already at #11 Loving Legacy Senior Care II",
    ]);
  });

  it("falls back to the spreadsheet name for an unlinked row, never to a raw id", () => {
    const lines = describeSkippedDoubleBookings(
      [{ staff_id: null, source_name: "S. Keni Makire", service_date: "2026-08-23", facility_id: "h10", againstFacilityIds: ["h11"] }],
      () => null,
      homeName,
    );
    expect(lines[0]).toMatch(/^S\. Keni Makire — Aug 23 —/);
    expect(lines[0]).not.toMatch(/h10|h11/);
  });

  it("sorts by caregiver then date, so the report reads as a list of people", () => {
    const lines = describeSkippedDoubleBookings(
      [
        { staff_id: "s-t", service_date: "2026-08-25", facility_id: "h10", againstFacilityIds: ["h11"] },
        { staff_id: "s-jone", service_date: "2026-08-23", facility_id: "h10", againstFacilityIds: ["h11"] },
        { staff_id: "s-jone", service_date: "2026-08-22", facility_id: "h10", againstFacilityIds: ["h11"] },
      ],
      (r) => (r.staff_id === "s-jone" ? "Jone Tunidau" : "Torika Cowa"),
      homeName,
    );
    expect(lines.map((l) => l.split(" — ").slice(0, 2).join(" — "))).toEqual([
      "Jone Tunidau — Aug 22",
      "Jone Tunidau — Aug 23",
      "Torika Cowa — Aug 25",
    ]);
  });

  it("split days get their own, non-alarming wording", () => {
    const lines = describeSplitDays(
      [{ staff_id: "s-c", service_date: "2026-08-04", facility_id: "h10", againstFacilityIds: ["h11"] }],
      () => "Corletta Hudson",
      homeName,
    );
    expect(lines[0]).toBe("Corletta Hudson — Aug 4 — #10 Golden Residence Senior Care II after #11 Loving Legacy Senior Care II");
    expect(lines[0]).not.toMatch(/skipped/);
  });
});

describe("doubleBookedOverrideNote", () => {
  it("carries its OWN prefix — never the unavailability one", () => {
    const note = doubleBookedOverrideNote("  Confirmed with both homes  ");
    expect(note).toBe("DOUBLE-BOOKED OVERRIDE: Confirmed with both homes");
    expect(note).not.toMatch(/UNAVAILABLE OVERRIDE/);
  });
});

describe("rowsOverlap", () => {
  it("is the pair form of intervalsOverlap", () => {
    expect(rowsOverlap(liveIn("h1", "2026-08-22"), liveIn("h2", "2026-08-22"))).toBe(true);
    expect(rowsOverlap(
      window("h1", "2026-08-22", [7, 0], [13, 0]),
      window("h2", "2026-08-22", [13, 33], [24 + 6, 59]),
    )).toBe(false);
  });
});
