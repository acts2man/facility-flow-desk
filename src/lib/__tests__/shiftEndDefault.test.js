import { describe, it, expect, beforeEach, vi } from "vitest";
import { laTimestamp, shiftDateDays, defaultShiftEnd } from "@/lib/schedulerV7Data";

// ─────────────────────────────────────────────────────────────────────────────
// Regression guard for the "12-hour default end" bug.
//
// Live shifts are 24-hour live-in: they start 07:00 and end 06:59 the FOLLOWING
// day (23h59m). For months, every creation path defaulted the end to 07:00+12h =
// 19:00 SAME day, producing 13,269 wrong rows. These tests prove every creation
// path now defaults to 06:59-next-day (derived from the service_date, never
// start+duration), that a hand-set custom end is never overwritten, and that no
// newly created row is a 12-hour shift.
// ─────────────────────────────────────────────────────────────────────────────

// In-memory schedule_assignment stand-in. Reads honour the gte/lte(service_date)
// window (how getPeriodAssignments/getWeek scope source vs target). Inserts are
// captured — insert() is BOTH awaitable (copyWeekScoped awaits it directly) and
// chainable via .select().single() (createAssignment reads the row back).
const store = { rows: [], inserts: [], timeOff: [] };

function makeReadQuery() {
  const q = { _gte: null, _lte: null };
  q.select = () => q;
  q.eq = () => q;
  q.gte = (_c, v) => { q._gte = v; return q; };
  q.lte = (_c, v) => { q._lte = v; return q; };
  q.order = () => q;
  q.range = (from, to) => {
    const data = store.rows
      .filter((r) => (!q._gte || r.service_date >= q._gte) && (!q._lte || r.service_date <= q._lte))
      .slice(from, to + 1);
    return Promise.resolve({ data, error: null });
  };
  return q;
}

function makeInsert(row) {
  const rows = Array.isArray(row) ? row : [row];
  rows.forEach((r) => store.inserts.push(r));
  const echo = { ...rows[0], id: `new-${store.inserts.length}` };
  const resolved = Promise.resolve({ data: echo, error: null });
  // Thenable so `await supabase.from(t).insert(x)` works (copyWeekScoped), AND
  // exposes .select().single() so createAssignment can read the row back.
  return {
    select: () => ({ single: () => resolved }),
    then: (onF, onR) => Promise.resolve({ data: null, error: null }).then(onF, onR),
  };
}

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
      if (table === "time_off") return { select: (...a) => makeTimeOffQuery().select(...a) };
      return {
        select: (...a) => makeReadQuery().select(...a),
        insert: (row) => makeInsert(row),
      };
    },
  },
}));
vi.mock("@/lib/payRateVisibility", () => ({ getPayRateVisibility: () => false }));
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

import { createAssignment as createAssignmentMain, copyWeekScoped } from "@/lib/schedulingData";
import { createAssignment as createAssignmentV7, copyWeek } from "@/lib/schedulerV7Data";

// Decompose a UTC ISO instant into its America/Los_Angeles wall-clock date+time.
function laParts(iso) {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(iso)).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  const hour = p.hour === "24" ? "00" : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${hour}:${p.minute}` };
}
const HOURS = (start, end) => (new Date(end).getTime() - new Date(start).getTime()) / 3600000;

beforeEach(() => {
  store.rows = [];
  store.inserts = [];
  store.timeOff = [];
});

describe("defaultShiftEnd — the live-in overnight boundary", () => {
  it("is 06:59 the NEXT calendar day, Pacific", () => {
    expect(laParts(defaultShiftEnd("2026-07-25"))).toEqual({ date: "2026-07-26", hm: "06:59" });
  });

  it("rolls the month/year correctly", () => {
    expect(laParts(defaultShiftEnd("2026-07-31")).date).toBe("2026-08-01");
    expect(laParts(defaultShiftEnd("2026-12-31")).date).toBe("2027-01-01");
  });

  it("stays 06:59-next-day across the spring-forward DST boundary", () => {
    // 2026 spring-forward is 2026-03-08 02:00. A 3/7 shift ends 3/8 06:59 PDT.
    expect(laParts(defaultShiftEnd("2026-03-07"))).toEqual({ date: "2026-03-08", hm: "06:59" });
  });

  it("is NOT a 12-hour offset from the 07:00 start", () => {
    const start = laTimestamp("2026-07-25", 7);
    const end = defaultShiftEnd("2026-07-25");
    expect(HOURS(start, end)).not.toBe(12);
    expect(HOURS(start, end)).toBeCloseTo(23.983, 2); // 23h59m
  });
});

describe("createAssignment (main scheduler) — single add / drag-assign / paste", () => {
  it("defaults shift_end to 06:59 next day when no times are passed", async () => {
    await createAssignmentMain({ facility_id: "f1", service_date: "2026-07-25", slot: 1, staff_id: "s1" });
    const row = store.inserts.at(-1);
    expect(laParts(row.shift_start)).toEqual({ date: "2026-07-25", hm: "07:00" });
    expect(laParts(row.shift_end)).toEqual({ date: "2026-07-26", hm: "06:59" });
    expect(HOURS(row.shift_start, row.shift_end)).not.toBe(12);
  });

  it("RESPECTS a hand-set custom end and start — never overwrites them", async () => {
    const customStart = laTimestamp("2026-07-25", 11);       // the intentional 11:00-start shift
    const customEnd = laTimestamp("2026-07-25", 13);          // the intentional 2-hour cover
    await createAssignmentMain({
      facility_id: "f1", service_date: "2026-07-25", slot: 1, staff_id: "s1",
      shift_start: customStart, shift_end: customEnd,
    });
    const row = store.inserts.at(-1);
    expect(row.shift_start).toBe(customStart);
    expect(row.shift_end).toBe(customEnd);
    expect(HOURS(row.shift_start, row.shift_end)).toBe(2);
  });
});

describe("createAssignment (v7 scheduler) — single add / drag-assign", () => {
  it("defaults shift_end to 06:59 next day", async () => {
    await createAssignmentV7({ facility_id: "f1", service_date: "2026-07-25", slot: 1, staff_id: "s1" });
    const row = store.inserts.at(-1);
    expect(laParts(row.shift_start)).toEqual({ date: "2026-07-25", hm: "07:00" });
    expect(laParts(row.shift_end)).toEqual({ date: "2026-07-26", hm: "06:59" });
    expect(HOURS(row.shift_start, row.shift_end)).not.toBe(12);
  });
});

describe("copy paths — carry source times, but fall back to 06:59 next day", () => {
  it("copyWeekScoped across a 14-day period: all 14 days end 06:59 next day", async () => {
    // A source row on each of the 14 days of 7/11–7/24, each a correct overnight
    // 07:00 → next-day 06:59 shift. Copy forward +14 into the empty next period.
    store.rows = Array.from({ length: 14 }, (_, i) => {
      const d = shiftDateDays("2026-07-11", i);
      return {
        facility_id: "f1", service_date: d, slot: 1, staff_id: `s${i}`, source_name: null,
        shift_start: laTimestamp(d, 7),
        shift_end: defaultShiftEnd(d),
      };
    });

    const r = await copyWeekScoped("2026-07-11", "2026-07-24", "2026-07-25", "2026-08-07", ["f1"]);
    expect(r.copied).toBe(14);
    expect(store.inserts).toHaveLength(14);
    store.inserts.forEach((row) => {
      const start = laParts(row.shift_start);
      const end = laParts(row.shift_end);
      expect(start.hm).toBe("07:00");
      expect(end.hm).toBe("06:59");
      // end date is exactly one day after the (copied) service_date
      expect(end.date).toBe(shiftDateDays(row.service_date, 1));
      expect(HOURS(row.shift_start, row.shift_end)).not.toBe(12);
    });
  });

  it("copyWeekScoped FALLBACK (source row missing an end) defaults to 06:59 next day, not 19:00", async () => {
    store.rows = [{
      facility_id: "f1", service_date: "2026-07-11", slot: 1, staff_id: "s1", source_name: null,
      // no shift_start / shift_end on the source row → engine must default
    }];
    const r = await copyWeekScoped("2026-07-11", "2026-07-24", "2026-07-25", "2026-08-07", ["f1"]);
    expect(r.copied).toBe(1);
    const row = store.inserts.at(-1);
    expect(laParts(row.shift_end)).toEqual({ date: "2026-07-26", hm: "06:59" });
    expect(HOURS(row.shift_start, row.shift_end)).not.toBe(12);
  });

  it("copyWeek (v7) FALLBACK defaults to 06:59 next day", async () => {
    store.rows = [{
      facility_id: "f1", service_date: "2026-07-11", slot: 1, staff_id: "s1", source_name: null,
    }];
    const r = await copyWeek("2026-07-11", "2026-07-17", "2026-07-18", "2026-07-24");
    expect(r.copied).toBe(1);
    const row = store.inserts.at(-1);
    expect(laParts(row.shift_end)).toEqual({ date: "2026-07-19", hm: "06:59" });
    expect(HOURS(row.shift_start, row.shift_end)).not.toBe(12);
  });
});

describe("count query — no newly created row is a 12-hour shift", () => {
  it("across every creation path exercised, zero inserts have a 12h duration", async () => {
    await createAssignmentMain({ facility_id: "f1", service_date: "2026-07-25", slot: 1, staff_id: "s1" });
    await createAssignmentV7({ facility_id: "f1", service_date: "2026-07-26", slot: 1, staff_id: "s2" });
    store.rows = [{ facility_id: "f1", service_date: "2026-07-11", slot: 1, staff_id: "s3", source_name: null,
      shift_start: laTimestamp("2026-07-11", 7), shift_end: defaultShiftEnd("2026-07-11") }];
    await copyWeekScoped("2026-07-11", "2026-07-24", "2026-07-25", "2026-08-07", ["f1"]);

    const twelveHourRows = store.inserts.filter((r) => HOURS(r.shift_start, r.shift_end) === 12);
    expect(twelveHourRows).toHaveLength(0);
    expect(store.inserts.length).toBeGreaterThan(0);
  });
});
