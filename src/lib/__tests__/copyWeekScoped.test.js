import { describe, it, expect, beforeEach, vi } from "vitest";
import { laTimestamp, shiftDateDays } from "@/lib/schedulerV7Data";

// ── Mock the Supabase client used by schedulingData ─────────────────────────
// A tiny in-memory stand-in for schedule_assignment: reads honour the
// gte/lte(service_date) window filter (that's how getPeriodAssignments scopes
// source vs target), and inserts are captured so we can assert exactly what the
// copy planned. No network, no live data.
const store = { rows: [], inserts: [], timeOff: [] };

function makeQuery() {
  const q = { _gte: null, _lte: null };
  q.select = () => q;
  q.eq = () => q;
  q.gte = (_col, v) => { q._gte = v; return q; };
  q.lte = (_col, v) => { q._lte = v; return q; };
  q.order = () => q;
  q.range = (from, to) => {
    const data = store.rows
      .filter((r) => (!q._gte || r.service_date >= q._gte) && (!q._lte || r.service_date <= q._lte))
      .slice(from, to + 1);
    return Promise.resolve({ data, error: null });
  };
  return q;
}

// time_off reads terminate on `.or(...)` (never `.range`) and return the
// acknowledged-unavailability rows staged in store.timeOff for the test.
function makeTimeOffQuery() {
  const q = {};
  q.select = () => q;
  q.eq = () => q;
  q.gte = () => q;
  q.lte = () => q;
  q.or = () => Promise.resolve({ data: store.timeOff, error: null });
  return q;
}

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from: (table) => {
      if (table === "time_off") {
        return { select: (...a) => makeTimeOffQuery().select(...a) };
      }
      return {
        select: (...a) => makeQuery().select(...a),
        insert: (row) => {
          store.inserts.push(row);
          return Promise.resolve({ data: null, error: null });
        },
      };
    },
  },
}));

// payRateVisibility is imported transitively; stub it so nothing reaches window.
vi.mock("@/lib/payRateVisibility", () => ({ getPayRateVisibility: () => false }));

// schedulerV7Data (source of the pure time helpers) transitively imports the
// base44 client, which touches window at module load. Stub the client — the
// helpers we use (laTimestamp/shiftDateDays) are pure math and don't need it.
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

import { copyWeekScoped } from "@/lib/schedulingData";

const LS2 = "fac-love-serenity-2";
const src = (service_date, staff_id, startHour, endDayOffset, endHour) => ({
  facility_id: LS2,
  service_date,
  slot: 1,
  staff_id,
  source_name: null,
  shift_start: laTimestamp(service_date, startHour),
  shift_end: laTimestamp(shiftDateDays(service_date, endDayOffset), endHour),
});

// A full previous pay period (7/11–7/24) with three overnight shifts, targeting
// the empty next period (7/25–8/7). Offset = the 14-day period length.
const SOURCE_START = "2026-07-11";
const SOURCE_END = "2026-07-24";
const TARGET_START = "2026-07-25";
const TARGET_END = "2026-08-07";

beforeEach(() => {
  store.rows = [];
  store.inserts = [];
  store.timeOff = [];
});

describe("copyWeekScoped — copy last period into the (empty) next period", () => {
  it("copies every source shift forward by the period length, empty target = nothing skipped", async () => {
    // 07:00 → next-day 06:59-style overnight shifts (endHour 6 the following day).
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6),
      src("2026-07-18", "s2", 7, 1, 6),
      src("2026-07-24", "s3", 7, 1, 6),
    ];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);

    expect(r).toMatchObject({ copied: 3, skipped: 0, found: 3, needsOverride: false });
    expect(store.inserts).toHaveLength(3);

    // 7/11 lands on 7/25 (+14), and the times are the SOURCE times shifted +14
    // in Pacific wall-clock — preserving 07:00 and the next-day overnight offset.
    const first = store.inserts.find((r2) => r2.service_date === "2026-07-25");
    expect(first).toBeTruthy();
    expect(first.shift_start).toBe(laTimestamp("2026-07-25", 7));
    expect(first.shift_end).toBe(laTimestamp("2026-07-26", 6));
    expect(first.slot).toBe(1);

    // The last source day (7/24) lands on the last target day (8/7).
    expect(store.inserts.some((r2) => r2.service_date === "2026-08-07")).toBe(true);
  });

  it("is idempotent — re-running with the target already populated is a no-op", async () => {
    // Source rows PLUS the already-copied target rows (same staff, +14 dates).
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6),
      src("2026-07-18", "s2", 7, 1, 6),
      src("2026-07-24", "s3", 7, 1, 6),
      src("2026-07-25", "s1", 7, 1, 6),
      src("2026-08-01", "s2", 7, 1, 6),
      src("2026-08-07", "s3", 7, 1, 6),
    ];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);

    expect(r).toMatchObject({ copied: 0, skipped: 3, found: 3, needsOverride: false });
    expect(store.inserts).toHaveLength(0);
  });

  it("skip check compares against the TARGET only — a full source week is NOT self-skipped", async () => {
    // Only source rows exist; target is empty. If the skip check wrongly compared
    // against the source, all rows would look 'already scheduled' → the reported
    // silent no-op. It must copy all of them.
    store.rows = [src("2026-07-12", "s1", 7, 1, 6), src("2026-07-20", "s2", 7, 1, 6)];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);

    expect(r.copied).toBe(2);
    expect(r.skipped).toBe(0);
    expect(r.found).toBe(2);
  });

  it("reports found=0 when nothing was scheduled last period (honest empty outcome)", async () => {
    store.rows = [];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);
    expect(r).toMatchObject({ copied: 0, skipped: 0, found: 0 });
  });

  it("acknowledged unavailability blocks the copy until an override reason is given, then stamps the note", async () => {
    // s1's 7/11 shift copies to 7/25 — where s1 is ACKNOWLEDGED unavailable.
    store.rows = [src("2026-07-11", "s1", 7, 1, 6), src("2026-07-18", "s2", 7, 1, 6)];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-24", ends_on: "2026-07-27", reason: "Vacation" },
    ];

    // First pass: no override reason → NOTHING is written, conflict reported.
    const blocked = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);
    expect(blocked.needsOverride).toBe(true);
    expect(blocked.copied).toBe(0);
    expect(store.inserts).toHaveLength(0);
    expect(blocked.conflicts).toHaveLength(1);
    expect(blocked.conflicts[0]).toMatchObject({ staff_id: "s1", service_date: "2026-07-25", reason: "Vacation" });

    // Second pass: override reason supplied → everything writes; the conflicting
    // row carries the "UNAVAILABLE OVERRIDE: …" marker, the clean row does not.
    const done = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2], { overrideReason: "Coverage emergency" });
    expect(done).toMatchObject({ copied: 2, needsOverride: false });
    const s1Row = store.inserts.find((r) => r.service_date === "2026-07-25");
    const s2Row = store.inserts.find((r) => r.service_date === "2026-08-01");
    expect(s1Row.note).toBe("UNAVAILABLE OVERRIDE: Coverage emergency");
    expect(s2Row.note).toBeUndefined();
  });

  it("SKIP leaves the conflicting shifts uncreated and copies everyone else", async () => {
    // Six conflicting shifts (two caregivers x three days) inside a larger copy —
    // the live Aug 22-24 case. Everything else must still land.
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6), // → 7/25, s1 acknowledged unavailable
      src("2026-07-12", "s1", 7, 1, 6), // → 7/26, s1 acknowledged unavailable
      src("2026-07-13", "s1", 7, 1, 6), // → 7/27, s1 acknowledged unavailable
      src("2026-07-11", "s2", 7, 1, 6), // → 7/25, s2 acknowledged unavailable
      src("2026-07-12", "s2", 7, 1, 6), // → 7/26, s2 acknowledged unavailable
      src("2026-07-13", "s2", 7, 1, 6), // → 7/27, s2 acknowledged unavailable
      src("2026-07-14", "s3", 7, 1, 6), // → 7/28, clean
      src("2026-07-18", "s4", 7, 1, 6), // → 8/1, clean
    ];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-25", ends_on: "2026-07-27", reason: "not_available" },
      { id: "t2", staff_id: "s2", starts_on: "2026-07-25", ends_on: "2026-07-27", reason: "personal" },
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2], { skipConflicts: true },
    );

    expect(r.needsOverride).toBe(false);
    expect(r.copied).toBe(2);              // only the two clean shifts
    expect(r.found).toBe(8);
    expect(r.skippedConflicts).toHaveLength(6);

    // A skipped shift leaves NO trace — it is never even attempted, so the
    // database trigger is never given the chance to raise check_violation.
    expect(store.inserts).toHaveLength(2);
    expect(store.inserts.map((i) => i.service_date).sort()).toEqual(["2026-07-28", "2026-08-01"]);
    expect(store.inserts.some((i) => i.staff_id === "s1" || i.staff_id === "s2")).toBe(false);
    // No cancelled / placeholder row of any kind, and no override stamped.
    store.inserts.forEach((i) => {
      expect(i.status).toBe("scheduled");
      expect(i.note).toBeUndefined();
      expect(i.unavailability_override).toBeUndefined();
    });

    // The report names who was left off, on which days, and why.
    const named = r.skippedConflicts.map((c) => `${c.staff_id}|${c.service_date}|${c.reason}`).sort();
    expect(named).toEqual([
      "s1|2026-07-25|not_available", "s1|2026-07-26|not_available", "s1|2026-07-27|not_available",
      "s2|2026-07-25|personal", "s2|2026-07-26|personal", "s2|2026-07-27|personal",
    ]);
  });

  it("a skipped row does not burn a slot — the next caregiver in that cell still gets slot 1", async () => {
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6), // conflicts on 7/25
      src("2026-07-11", "s2", 7, 1, 6), // clean, same home + same target date
    ];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-25", ends_on: "2026-07-25", reason: "personal" },
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2], { skipConflicts: true },
    );

    expect(r.copied).toBe(1);
    expect(store.inserts).toHaveLength(1);
    expect(store.inserts[0].staff_id).toBe("s2");
    expect(store.inserts[0].slot).toBe(1);
  });

  it("SKIP still fills only the gaps — target rows already scheduled are kept", async () => {
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6), // conflicts on 7/25
      src("2026-07-12", "s2", 7, 1, 6), // → 7/26, already in the target
      src("2026-07-13", "s3", 7, 1, 6), // → 7/27, genuinely new
      src("2026-07-26", "s2", 7, 1, 6), // the existing target row
    ];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-25", ends_on: "2026-07-25", reason: "personal" },
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2], { skipConflicts: true },
    );

    expect(r.copied).toBe(1);            // only s3
    expect(r.skipped).toBe(1);           // s2 — already scheduled
    expect(r.skippedConflicts).toHaveLength(1);
    expect(store.inserts).toHaveLength(1);
    expect(store.inserts[0].service_date).toBe("2026-07-27");
  });

  it("without a decision the copy still asks first — skip is never assumed", async () => {
    store.rows = [src("2026-07-11", "s1", 7, 1, 6), src("2026-07-18", "s2", 7, 1, 6)];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-25", ends_on: "2026-07-25", reason: "personal" },
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);
    expect(r.needsOverride).toBe(true);
    expect(store.inserts).toHaveLength(0);
  });

  it("override still wins over skip — the reason is written to the conflicting row", async () => {
    store.rows = [src("2026-07-11", "s1", 7, 1, 6), src("2026-07-18", "s2", 7, 1, 6)];
    store.timeOff = [
      { id: "t1", staff_id: "s1", starts_on: "2026-07-25", ends_on: "2026-07-25", reason: "personal" },
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2],
      { skipConflicts: true, overrideReason: "Coverage emergency" },
    );

    expect(r.copied).toBe(2);
    expect(r.skippedConflicts).toHaveLength(0);
    const s1Row = store.inserts.find((i) => i.service_date === "2026-07-25");
    expect(s1Row.note).toBe("UNAVAILABLE OVERRIDE: Coverage emergency");
    expect(s1Row.unavailability_override).toBe(true);
    expect(s1Row.unavailability_override_reason).toBe("Coverage emergency");
  });

  it("a 7-day window copies exactly 7 days, offset by 7", async () => {
    // The "Last week" option: source = the most recent 7 days of the previous
    // period, target = the first 7 days of the period on the board.
    store.rows = [
      src("2026-07-14", "s0", 7, 1, 6), // BEFORE the 7-day source window — not copied
      src("2026-07-18", "s1", 7, 1, 6), // → 7/25
      src("2026-07-24", "s2", 7, 1, 6), // → 7/31 (last day of the 7-day target)
    ];

    const r = await copyWeekScoped("2026-07-18", "2026-07-24", "2026-07-25", "2026-07-31", [LS2]);

    expect(r.found).toBe(2);
    expect(r.copied).toBe(2);
    expect(store.inserts.map((i) => i.service_date).sort()).toEqual(["2026-07-25", "2026-07-31"]);
    // Times carried from the source row and shifted +7, not +14.
    const first = store.inserts.find((i) => i.service_date === "2026-07-25");
    expect(first.shift_start).toBe(laTimestamp("2026-07-25", 7));
    expect(first.shift_end).toBe(laTimestamp("2026-07-26", 6));
  });

  it("scope filter limits the copy to the chosen home", async () => {
    store.rows = [
      src("2026-07-11", "s1", 7, 1, 6), // LS2
      { ...src("2026-07-11", "s9", 7, 1, 6), facility_id: "other-home" },
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);
    expect(r.found).toBe(1);
    expect(r.copied).toBe(1);
    expect(store.inserts).toHaveLength(1);
    expect(store.inserts[0].facility_id).toBe(LS2);
  });
});

// ── Cancelled source shifts are never carried forward ───────────────────────
// A cancelled row is a CLOSED shift. Copying it would resurrect it as live,
// scheduled work at the target dates — which is exactly the failure that put
// 249 phantom shifts on the board on 2026-08-21 (an accidental Copy Forward
// onto the wrong pay period, then reversed by cancelling every row). Without
// this guard the next copy would silently re-do the mistake.
describe("copyWeekScoped — cancelled source shifts", () => {
  it("never copies a cancelled shift, and says how many it left behind", async () => {
    store.rows = [
      { ...src("2026-07-11", "s1", 7, 1, 6), status: "scheduled" },
      { ...src("2026-07-12", "s2", 7, 1, 6), status: "cancelled" },
      { ...src("2026-07-13", "s3", 7, 1, 6), status: "cancelled" },
    ];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);

    expect(r).toMatchObject({ copied: 1, found: 1, skippedCancelled: 2 });
    expect(store.inserts).toHaveLength(1);
    expect(store.inserts[0].service_date).toBe("2026-07-25");
    // And nothing cancelled leaked into the target as a live row.
    expect(store.inserts.every((i) => i.status === "scheduled")).toBe(true);
  });

  it("reports skippedCancelled 0 when no source shift is cancelled", async () => {
    store.rows = [src("2026-07-11", "s1", 7, 1, 6)];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, [LS2]);
    expect(r).toMatchObject({ copied: 1, found: 1, skippedCancelled: 0 });
  });
});

// ── Double-booking guard ────────────────────────────────────────────────────
// The copy did not CREATE the 60 double-booked shifts in 8/22–9/4; it carried
// forward the 60 that were already in 8/8–8/21. These cover that exact shape:
// the duplicate must never be written, and the report must NAME it.
describe("copyWeekScoped — double-booking guard", () => {
  // A second home, so a caregiver can be in two places.
  const OTHER = "fac-golden-residence-2";
  const at = (facility_id, service_date, staff_id, startHour, endDayOffset, endHour) => ({
    ...src(service_date, staff_id, startHour, endDayOffset, endHour),
    facility_id,
  });

  it("asks before writing anything when a copy would double-book — and writes NOTHING", async () => {
    // One caregiver, two homes, IDENTICAL live-in hours: 57 of the 59 conflicting
    // days on the live board are exactly this.
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-11", "s1", 7, 1, 6),
      at(LS2, "2026-07-12", "s2", 7, 1, 6), // clean
    ];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);

    expect(r.needsDoubleBookingDecision).toBe(true);
    expect(r.needsOverride).toBe(false); // a DIFFERENT guard, not tripped here
    expect(r.copied).toBe(0);
    expect(store.inserts).toHaveLength(0); // nothing written, not even the clean row
    expect(r.doubleBookings).toHaveLength(1);
    expect(r.doubleBookings[0]).toMatchObject({ staff_id: "s1", service_date: "2026-07-25" });
    // Both homes are carried back, because the decision is WHICH one they are at.
    expect(r.doubleBookings[0].againstFacilityIds).toEqual([LS2]);
    expect(r.doubleBookings[0].facility_id).toBe(OTHER);
  });

  it("SKIP leaves NO row behind for the duplicate and copies everything else", async () => {
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-11", "s1", 7, 1, 6), // the duplicate
      at(LS2, "2026-07-12", "s2", 7, 1, 6),
      at(OTHER, "2026-07-13", "s3", 7, 1, 6),
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null, { skipDoubleBookings: true },
    );

    expect(r.copied).toBe(3);
    expect(r.skippedDoubleBookings).toHaveLength(1);
    expect(store.inserts).toHaveLength(3);
    // Not a cancelled row, not a placeholder — simply never created, so it can
    // never surface later as a missing timesheet.
    expect(store.inserts.some((i) => i.facility_id === OTHER && i.service_date === "2026-07-25")).toBe(false);
    expect(store.inserts.every((i) => i.status === "scheduled")).toBe(true);
    // The shift the caregiver already held that day IS copied — a skip never
    // leaves them with neither.
    expect(store.inserts.some((i) => i.facility_id === LS2 && i.service_date === "2026-07-25")).toBe(true);
  });

  it("a legitimate SPLIT DAY copies without a warning (Corletta Hudson's Aug 4)", async () => {
    // #8 07:00–13:00, then #10 13:33 → 06:59 next day. Non-overlapping: real.
    store.rows = [
      { ...at(LS2, "2026-07-11", "s1", 7, 0, 13), shift_end: laTimestamp("2026-07-11", 13) },
      { ...at(OTHER, "2026-07-11", "s1", 13, 1, 6), shift_start: laTimestamp("2026-07-11", 13) },
    ];

    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);

    expect(r.needsDoubleBookingDecision).toBe(false);
    expect(r.doubleBookings).toHaveLength(0);
    expect(r.copied).toBe(2);           // BOTH halves of the day copy
    expect(store.inserts).toHaveLength(2);
    // It is mentioned, not blocked.
    expect(r.splitDays).toHaveLength(1);
    expect(r.splitDays[0]).toMatchObject({ staff_id: "s1", service_date: "2026-07-25" });
  });

  it("a duplicate against a shift ALREADY in the target is skipped too", async () => {
    // The gap-filling re-run: the caregiver is already on the board at one home
    // that day, and the copy would add an overlapping second one.
    store.rows = [
      at(OTHER, "2026-07-11", "s1", 7, 1, 6), // source → 7/25 at OTHER
      at(LS2, "2026-07-25", "s1", 7, 1, 6),   // already scheduled in the TARGET
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null, { skipDoubleBookings: true },
    );

    expect(r.copied).toBe(0);
    expect(store.inserts).toHaveLength(0);
    expect(r.skippedDoubleBookings).toHaveLength(1);
    expect(r.skippedDoubleBookings[0].againstFacilityIds).toEqual([LS2]);
  });

  it("two rows at the SAME home on one day is never a double-booking", async () => {
    store.rows = [
      { ...at(LS2, "2026-07-11", "s1", 7, 1, 6), slot: 1 },
      { ...at(LS2, "2026-07-11", "s1", 7, 1, 6), slot: 2 },
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);
    expect(r.doubleBookings).toHaveLength(0);
    expect(r.needsDoubleBookingDecision).toBe(false);
  });

  it("copy-anyway writes the duplicate with its OWN note, never the unavailability marker", async () => {
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-11", "s1", 7, 1, 6),
    ];

    const r = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null,
      { doubleBookingReason: "Confirmed with both homes by phone" },
    );

    expect(r.copied).toBe(2);
    const dup = store.inserts.find((i) => i.facility_id === OTHER);
    expect(dup.note).toBe("DOUBLE-BOOKED OVERRIDE: Confirmed with both homes by phone");
    // The unavailability override report reads the COLUMNS. They stay untouched.
    expect(dup.unavailability_override).toBeUndefined();
    expect(dup.unavailability_override_reason).toBeUndefined();
    // The row that was already fine carries no note at all.
    expect(store.inserts.find((i) => i.facility_id === LS2).note).toBeUndefined();
  });

  it("rejects a copy-anyway reason shorter than the floor, before anything is written", async () => {
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-11", "s1", 7, 1, 6),
    ];
    await expect(
      copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null, { doubleBookingReason: "too short" }),
    ).rejects.toThrow(/at least 10 characters/);
    expect(store.inserts).toHaveLength(0);
  });

  it("both guards compose — one decision each, and neither is written until both are made", async () => {
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-11", "s1", 7, 1, 6), // double-booking
      at(LS2, "2026-07-12", "s2", 7, 1, 6),   // lands on s2's acknowledged day off
      at(LS2, "2026-07-13", "s3", 7, 1, 6),   // clean
    ];
    store.timeOff = [
      { id: "t1", staff_id: "s2", starts_on: "2026-07-26", ends_on: "2026-07-26", reason: "personal" },
    ];

    const asked = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);
    expect(asked.needsOverride).toBe(true);
    expect(asked.needsDoubleBookingDecision).toBe(true);
    expect(store.inserts).toHaveLength(0);

    const done = await copyWeekScoped(
      SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null,
      { skipConflicts: true, skipDoubleBookings: true },
    );
    expect(done.copied).toBe(2); // s1's kept home + s3
    expect(done.skippedConflicts).toHaveLength(1);
    expect(done.skippedDoubleBookings).toHaveLength(1);
    expect(store.inserts).toHaveLength(2);
  });

  // The two guards meet. A cancelled row in the TARGET is not a shift anybody is
  // holding, so it can never be the other half of a double-booking — blocking a
  // legitimate copy against one would be the same infer-from-stale-state bug the
  // cancelled fix exists to remove.
  it("a CANCELLED shift already in the target never blocks the copy", async () => {
    store.rows = [
      // Source: one live shift for s1 on 7/11 → lands on 7/25.
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      // Target: s1 already has a CANCELLED shift at the other home on 7/25.
      { ...at(OTHER, "2026-07-25", "s1", 7, 1, 6), status: "cancelled" },
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);
    expect(r.doubleBookings).toHaveLength(0);
    expect(r.needsDoubleBookingDecision).toBeFalsy();
    expect(r.copied).toBe(1);
  });

  // ...and a LIVE one still does.
  it("a LIVE shift already in the target still blocks it", async () => {
    store.rows = [
      at(LS2, "2026-07-11", "s1", 7, 1, 6),
      at(OTHER, "2026-07-25", "s1", 7, 1, 6),
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);
    expect(r.doubleBookings).toHaveLength(1);
    expect(r.copied).toBe(0);
  });

  it("an unlinked spreadsheet name is never flagged — there is no identity to follow", async () => {
    store.rows = [
      { ...at(LS2, "2026-07-11", null, 7, 1, 6), source_name: "J. Doe" },
      { ...at(OTHER, "2026-07-11", null, 7, 1, 6), source_name: "J. Doe" },
    ];
    const r = await copyWeekScoped(SOURCE_START, SOURCE_END, TARGET_START, TARGET_END, null);
    expect(r.doubleBookings).toHaveLength(0);
    expect(r.copied).toBe(2);
  });
});
