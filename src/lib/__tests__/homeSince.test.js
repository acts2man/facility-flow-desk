import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { currentHomeStart, resolveAssignmentHomes, formatUsDate } from "@/lib/homeSince";

// Every case here is spelled out against the rules in the header of src/lib/homeSince.js.
const A = "facility-A";
const B = "facility-B";
const C = "facility-C";
let n = 0;
const row = (status, start, end, facility, id) => ({
  id: id ?? `r${String(++n).padStart(3, "0")}`,
  status,
  start_date: start,
  end_date: end,
  facility_id: facility,
});

describe("currentHomeStart: the result shape", () => {
  it("returns every documented key", () => {
    const r = currentHomeStart([row("active", "2025-03-01", null, A, "x1")]);
    expect(Object.keys(r).sort()).toEqual(
      ["active_assignment_id", "active_row_count", "active_start", "ambiguous", "date", "reason", "run_row_count"].sort(),
    );
  });
});

describe("currentHomeStart: moves", () => {
  it("cross-home move: a move to another home restarts the clock at the new home", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-06-14", A),
      row("active", "2024-06-15", null, B, "now"),
    ]);
    expect(r).toMatchObject({ date: "2024-06-15", reason: "ok", run_row_count: 1, active_assignment_id: "now", ambiguous: false });
  });

  it("room change only: two rows at the same home, 1 day apart, keep the FIRST start", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-06-14", A),
      row("active", "2024-06-15", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-01-01", reason: "ok", run_row_count: 2 });
  });

  it("A to B to A: moving back to a previous home restarts the clock at the return", () => {
    const r = currentHomeStart([
      row("completed", "2023-01-01", "2023-05-31", A),
      row("completed", "2023-06-01", "2023-11-30", B),
      row("active", "2023-12-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2023-12-01", reason: "ok", run_row_count: 1 });
  });

  it("three rooms in a row at one home, then a transfer: only the last home's run counts", () => {
    const r = currentHomeStart([
      row("completed", "2022-01-01", "2022-02-28", A),
      row("completed", "2022-03-01", "2022-04-30", A),
      row("completed", "2022-05-01", "2022-07-31", B),
      row("completed", "2022-08-01", "2022-09-30", B),
      row("active", "2022-10-01", null, B),
    ]);
    expect(r).toMatchObject({ date: "2022-05-01", run_row_count: 3 });
  });

  it("never transferred: one active row gives its own start", () => {
    const r = currentHomeStart([row("active", "2025-03-01", null, A, "only")]);
    expect(r).toMatchObject({ date: "2025-03-01", reason: "ok", run_row_count: 1, active_row_count: 1, ambiguous: false, active_start: "2025-03-01" });
  });

  it("same-home readmission after a gap: the readmission date, not the first admission", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-02-10", A),
      row("active", "2024-03-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-03-01", reason: "ok", run_row_count: 1 });
  });
});

describe("currentHomeStart: rows that are dropped", () => {
  it("an earlier row with no home is ignored (it neither starts a run nor breaks one)", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-03-31", null),
      row("completed", "2024-04-01", "2024-05-31", A),
      row("active", "2024-06-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-04-01", reason: "ok", run_row_count: 2 });
  });

  it("a homeless row BETWEEN two rows of one home does not break the run", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-03-31", A),
      row("completed", "2024-03-31", "2024-04-30", ""), // empty string counts as no home
      row("active", "2024-04-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
  });

  it("active row with a null home: no date, reason says so, active_start is still reported, and no home is guessed", () => {
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-06-14", A),
      row("active", "2024-06-15", null, null, "nohome"),
    ]);
    expect(r).toMatchObject({ date: null, reason: "active_assignment_has_no_home", active_start: "2024-06-15", active_assignment_id: "nohome", run_row_count: 0 });
  });

  it("a reserved row is ignored: it cannot start a run and cannot break one", () => {
    const cont = currentHomeStart([
      row("completed", "2024-01-01", "2024-03-31", A),
      row("reserved", "2024-03-20", null, B), // a reservation at another home in the middle
      row("active", "2024-04-01", null, A),
    ]);
    expect(cont).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
    const solo = currentHomeStart([
      row("reserved", "2023-01-01", null, A), // an old reservation at the SAME home must not pull the date back
      row("active", "2024-04-01", null, A),
    ]);
    expect(solo).toMatchObject({ date: "2024-04-01", run_row_count: 1 });
  });

  it("any other status is ignored too (cancelled, pending, wrong case)", () => {
    const r = currentHomeStart([
      row("cancelled", "2023-01-01", "2023-02-01", A),
      row("pending", "2023-06-01", null, A),
      row("Completed", "2023-09-01", "2023-12-31", A), // 'completed' must match exactly
      row("Active", "2024-01-01", null, A), // and so must 'active'
      row("active", "2024-04-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-04-01", run_row_count: 1, active_row_count: 1 });
  });

  it("a history row with no valid start date is dropped", () => {
    const r = currentHomeStart([
      row("completed", null, "2024-03-31", A),
      row("completed", "not-a-date", "2024-03-31", A),
      row("active", "2024-04-01", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-04-01", run_row_count: 1 });
  });
});

describe("currentHomeStart: the active row", () => {
  it("two active rows: ambiguous, the latest start wins", () => {
    const r = currentHomeStart([
      row("active", "2024-01-01", null, A, "old"),
      row("active", "2024-09-01", null, B, "new"),
    ]);
    expect(r).toMatchObject({ date: "2024-09-01", reason: "ok", ambiguous: true, active_row_count: 2, active_assignment_id: "new", run_row_count: 1 });
  });

  it("two active rows with the same start: the smallest id wins", () => {
    const r = currentHomeStart([
      row("active", "2024-09-01", null, B, "b-id"),
      row("active", "2024-09-01", null, A, "a-id"),
    ]);
    expect(r).toMatchObject({ ambiguous: true, active_assignment_id: "a-id" });
  });

  it("an active row that has a start beats an active row that has none", () => {
    const r = currentHomeStart([
      row("active", null, null, A, "nostart"),
      row("active", "2024-09-01", null, A, "hasstart"),
    ]);
    expect(r).toMatchObject({ date: "2024-09-01", ambiguous: true, active_assignment_id: "hasstart" });
  });

  it("active row missing its start date: no date, with the reason", () => {
    for (const bad of [null, undefined, "", "2024-13-01", "garbage"]) {
      const r = currentHomeStart([row("completed", "2024-01-01", "2024-03-31", A), row("active", bad, null, A, "nostart")]);
      expect(r).toMatchObject({ date: null, reason: "active_assignment_missing_start_date", active_start: null, active_assignment_id: "nostart" });
    }
  });

  it("missing start is reported before missing home when both are true", () => {
    const r = currentHomeStart([row("active", null, null, null, "both")]);
    expect(r.reason).toBe("active_assignment_missing_start_date");
  });
});

describe("currentHomeStart: no active row", () => {
  it("no rows", () => {
    expect(currentHomeStart([])).toMatchObject({ date: null, reason: "no_active_assignment", active_row_count: 0, run_row_count: 0, ambiguous: false, active_assignment_id: null, active_start: null });
  });

  it("only completed rows", () => {
    const r = currentHomeStart([row("completed", "2023-01-01", "2023-06-30", A), row("completed", "2023-07-01", "2023-12-31", A)]);
    expect(r).toMatchObject({ date: null, reason: "no_active_assignment", active_row_count: 0 });
  });

  it("never throws on a non-array or malformed rows (rule 9)", () => {
    for (const bad of [undefined, null, 0, 5, "text", {}, true]) {
      expect(currentHomeStart(bad)).toMatchObject({ date: null, reason: "no_active_assignment" });
    }
    const r = currentHomeStart([null, undefined, 7, "x", [], row("active", "2025-02-01", null, A)]);
    expect(r).toMatchObject({ date: "2025-02-01", reason: "ok" });
    expect(() => currentHomeStart([{ status: "active" }, { status: "completed", start_date: 5, facility_id: A }])).not.toThrow();
    expect(() => currentHomeStart([row("active", "2025-01-01", null, A)], null)).not.toThrow();
  });
});

describe("currentHomeStart: the one-day gap rule", () => {
  const pair = (end, start, opts) =>
    currentHomeStart([row("completed", "2024-01-01", end, A), row("active", start, null, A)], opts);

  it("gap 0 (same day) is continuous", () => {
    expect(pair("2024-06-15", "2024-06-15")).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
  });

  it("gap 1 (ends 11/29, starts 11/30: a normal transfer) is continuous", () => {
    expect(pair("2024-11-29", "2024-11-30")).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
  });

  it("gap 2 breaks the run: the new row is a readmission", () => {
    expect(pair("2024-11-29", "2024-12-01")).toMatchObject({ date: "2024-12-01", run_row_count: 1 });
  });

  it("an overlap (next starts BEFORE the previous ended) is continuous", () => {
    expect(pair("2024-07-10", "2024-07-01")).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
  });

  it("maxGapDays 3: a gap of 3 is continuous, a gap of 4 breaks", () => {
    expect(pair("2024-06-10", "2024-06-13", { maxGapDays: 3 })).toMatchObject({ date: "2024-01-01", run_row_count: 2 });
    expect(pair("2024-06-10", "2024-06-14", { maxGapDays: 3 })).toMatchObject({ date: "2024-06-14", run_row_count: 1 });
  });

  it("maxGapDays 0: only the same day is continuous", () => {
    expect(pair("2024-06-15", "2024-06-15", { maxGapDays: 0 })).toMatchObject({ date: "2024-01-01" });
    expect(pair("2024-06-14", "2024-06-15", { maxGapDays: 0 })).toMatchObject({ date: "2024-06-15" });
  });

  it("an unusable maxGapDays falls back to the default of 1", () => {
    for (const bad of [-1, 1.5, "3", NaN, null, undefined, {}]) {
      expect(pair("2024-11-29", "2024-11-30", { maxGapDays: bad })).toMatchObject({ date: "2024-01-01" }); // gap 1 stays continuous
      expect(pair("2024-11-29", "2024-12-01", { maxGapDays: bad })).toMatchObject({ date: "2024-12-01" }); // gap 2 still breaks
    }
  });

  it("previous row open (no end_date): never breaks the run, however far apart", () => {
    const r = currentHomeStart([row("completed", "2020-01-01", null, A), row("active", "2025-06-01", null, A)]);
    expect(r).toMatchObject({ date: "2020-01-01", run_row_count: 2 });
  });

  it("an end_date that is not a real date counts as no end_date", () => {
    const r = currentHomeStart([row("completed", "2020-01-01", "2020-02-30", A), row("active", "2025-06-01", null, A)]);
    expect(r).toMatchObject({ date: "2020-01-01", run_row_count: 2 });
  });

  it("a different home breaks the run even with gap 0", () => {
    const r = currentHomeStart([row("completed", "2024-01-01", "2024-06-15", A), row("active", "2024-06-15", null, B)]);
    expect(r).toMatchObject({ date: "2024-06-15", run_row_count: 1 });
  });

  it("the gap is measured against the PREVIOUS row only", () => {
    // rows 1-2 continuous, row 3 starts 5 days after row 2 ended: new run
    const r = currentHomeStart([
      row("completed", "2024-01-01", "2024-02-10", A),
      row("completed", "2024-02-11", "2024-03-01", A),
      row("active", "2024-03-06", null, A),
    ]);
    expect(r).toMatchObject({ date: "2024-03-06", run_row_count: 1 });
  });
});

describe("currentHomeStart: calendar edges", () => {
  const pair = (end, start) => currentHomeStart([row("completed", "2020-01-01", end, A), row("active", start, null, A)]);

  it("2024 is a leap year: Feb 28 -> Feb 29 is gap 1 (continuous)", () => {
    expect(pair("2024-02-28", "2024-02-29")).toMatchObject({ date: "2020-01-01", run_row_count: 2 });
  });

  it("2024 is a leap year: Feb 29 -> Mar 1 is gap 1 (continuous)", () => {
    expect(pair("2024-02-29", "2024-03-01")).toMatchObject({ date: "2020-01-01", run_row_count: 2 });
  });

  it("2024 is a leap year: Feb 28 -> Mar 1 is gap 2 (breaks), the day Feb 29 sits between them", () => {
    expect(pair("2024-02-28", "2024-03-01")).toMatchObject({ date: "2024-03-01", run_row_count: 1 });
  });

  it("2025 is not a leap year: Feb 28 -> Mar 1 is gap 1 (continuous)", () => {
    expect(pair("2025-02-28", "2025-03-01")).toMatchObject({ date: "2020-01-01", run_row_count: 2 });
  });

  it("a month and a year boundary are plain calendar days", () => {
    expect(pair("2024-12-31", "2025-01-01")).toMatchObject({ date: "2020-01-01" });
    expect(pair("2024-12-30", "2025-01-01")).toMatchObject({ date: "2025-01-01" });
    expect(pair("2024-04-30", "2024-05-01")).toMatchObject({ date: "2020-01-01" });
  });

  it("1900 was not a leap year and 2000 was (century rule)", () => {
    expect(formatUsDate("1900-02-29")).toBe("");
    expect(formatUsDate("2000-02-29")).toBe("02/29/2000");
  });

  it("a start date of 2025-02-29 (not a real day) is treated as no start date", () => {
    const r = currentHomeStart([row("active", "2025-02-29", null, A)]);
    expect(r.reason).toBe("active_assignment_missing_start_date");
  });
});

describe("currentHomeStart: order and purity", () => {
  const rows = () => [
    row("completed", "2023-01-01", "2023-05-31", A, "i1"),
    row("completed", "2023-06-01", "2023-11-30", B, "i2"),
    row("completed", "2023-12-01", "2024-02-29", A, "i3"),
    row("active", "2024-03-01", null, A, "i4"),
  ];

  it("rows out of order give the same answer as rows in order", () => {
    const inOrder = currentHomeStart(rows());
    expect(inOrder).toMatchObject({ date: "2023-12-01", run_row_count: 2 });
    const [r1, r2, r3, r4] = rows();
    for (const shuffled of [[r4, r3, r2, r1], [r3, r1, r4, r2], [r2, r4, r1, r3]]) {
      expect(currentHomeStart(shuffled)).toEqual(inOrder);
    }
  });

  it("two rows that start the same day are ordered by id", () => {
    const x = row("completed", "2024-01-01", "2024-01-31", A, "b");
    const y = row("active", "2024-01-01", null, A, "a");
    expect(currentHomeStart([x, y])).toEqual(currentHomeStart([y, x]));
  });

  it("does not change the rows it is given", () => {
    const input = rows();
    const copy = JSON.parse(JSON.stringify(input));
    currentHomeStart(input);
    expect(input).toEqual(copy);
  });
});

describe("resolveAssignmentHomes", () => {
  const bedMap = { b1: { id: "b1", room_id: "r1" }, b2: { id: "b2", room_id: "r2" }, b3: { id: "b3", room_id: "rX" }, b4: { id: "b4" } };
  const roomMap = { r1: { id: "r1", facility_id: A }, r2: { id: "r2", facility_id: B }, r5: { id: "r5" } };

  it("walks Assignment -> Bed -> Room -> Facility", () => {
    const out = resolveAssignmentHomes([{ id: "1", bed_id: "b1" }, { id: "2", bed_id: "b2" }], bedMap, roomMap);
    expect(out.map((a) => a.facility_id)).toEqual([A, B]);
  });

  it("a missing link at any step gives null", () => {
    const out = resolveAssignmentHomes(
      [
        { id: "1", bed_id: "nope" }, // no such bed
        { id: "2", bed_id: "b3" }, // bed points at a room that does not exist
        { id: "3", bed_id: "b4" }, // bed has no room_id
        { id: "4", bed_id: null }, // assignment has no bed
        { id: "5" }, // no bed_id key at all
      ],
      bedMap,
      roomMap,
    );
    expect(out.map((a) => a.facility_id)).toEqual([null, null, null, null, null]);
    expect(resolveAssignmentHomes([{ id: "6", bed_id: "b1" }], { b1: { room_id: "r5" } }, roomMap)[0].facility_id).toBeNull(); // room has no facility_id
  });

  it("never trusts a facility_id already on the row (or a resident column): the chain decides", () => {
    const out = resolveAssignmentHomes([{ id: "1", bed_id: "b1", facility_id: "stale-home", resident_assigned_facility_id: "stale" }], bedMap, roomMap);
    expect(out[0].facility_id).toBe(A);
    const broken = resolveAssignmentHomes([{ id: "2", bed_id: "nope", facility_id: "stale-home" }], bedMap, roomMap);
    expect(broken[0].facility_id).toBeNull();
  });

  it("keeps the other fields and does not change its input", () => {
    const input = [{ id: "1", status: "active", start_date: "2025-01-01", end_date: null, bed_id: "b1" }];
    const copy = JSON.parse(JSON.stringify(input));
    const out = resolveAssignmentHomes(input, bedMap, roomMap);
    expect(out[0]).toMatchObject({ id: "1", status: "active", start_date: "2025-01-01", end_date: null, bed_id: "b1", facility_id: A });
    expect(input).toEqual(copy);
    expect(out[0]).not.toBe(input[0]);
  });

  it("accepts Map lookups as well as plain objects", () => {
    const out = resolveAssignmentHomes([{ id: "1", bed_id: "b1" }], new Map(Object.entries(bedMap)), new Map(Object.entries(roomMap)));
    expect(out[0].facility_id).toBe(A);
  });

  it("never throws: a non-array gives [], missing maps give null homes", () => {
    for (const bad of [undefined, null, 0, "x", {}]) expect(resolveAssignmentHomes(bad, bedMap, roomMap)).toEqual([]);
    expect(resolveAssignmentHomes([{ id: "1", bed_id: "b1" }], undefined, undefined)[0].facility_id).toBeNull();
    expect(resolveAssignmentHomes([null, 5, { id: "1", bed_id: "b1" }], bedMap, roomMap)).toHaveLength(1);
  });

  it("feeds currentHomeStart end to end (a transfer back and forth)", () => {
    const rowsIn = [
      { id: "1", status: "completed", start_date: "2024-01-01", end_date: "2024-03-31", bed_id: "b1" },
      { id: "2", status: "completed", start_date: "2024-04-01", end_date: "2024-08-31", bed_id: "b2" },
      { id: "3", status: "active", start_date: "2024-09-01", end_date: null, bed_id: "b1" },
    ];
    expect(currentHomeStart(resolveAssignmentHomes(rowsIn, bedMap, roomMap))).toMatchObject({ date: "2024-09-01", run_row_count: 1 });
  });
});

describe("formatUsDate", () => {
  it("valid dates become MM/DD/YYYY", () => {
    expect(formatUsDate("2025-11-30")).toBe("11/30/2025");
    expect(formatUsDate("2024-02-29")).toBe("02/29/2024");
    expect(formatUsDate("2026-01-05")).toBe("01/05/2026");
  });

  it("null, undefined and non-strings give an empty string", () => {
    for (const v of [null, undefined, 20251130, {}, [], true, NaN]) expect(formatUsDate(v)).toBe("");
  });

  it("garbage gives an empty string", () => {
    for (const v of ["", "garbage", "2025-02-30", "2025-13-01", "2025-00-10", "2025-01-00", "2025-1-5", "25-01-05", "2025/01/05",
      "2025-01-05T00:00:00Z", " 2025-01-05", "2025-01-05 ", "0099-01-01"]) {
      expect(formatUsDate(v)).toBe("");
    }
  });

  it("does not shift with the machine time zone (string surgery, not a Date)", () => {
    const keep = process.env.TZ;
    try {
      for (const tz of ["America/Los_Angeles", "Pacific/Auckland", "UTC"]) {
        process.env.TZ = tz;
        expect(formatUsDate("2025-03-09")).toBe("03/09/2025");
      }
    } finally {
      if (keep === undefined) delete process.env.TZ; else process.env.TZ = keep;
    }
  });
});

describe("homeSince.js stays pure (CLAUDE.md section 3 rule 10)", () => {
  const source = fs.readFileSync(path.resolve(process.cwd(), "src/lib/homeSince.js"), "utf8");
  // strip comments so the header's own words ("no Date objects") do not count
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

  it("has no imports", () => {
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\brequire\(/);
  });

  it("makes no network call and reads no clock", () => {
    for (const banned of [/\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bnew\s+Date\b/, /\bDate\.now\b/, /\bDate\.parse\b/, /\btoISOString\b/, /\bperformance\.now\b/, /\bsetTimeout\b/, /\bMath\.random\b/]) {
      expect(code).not.toMatch(banned);
    }
  });

  it("uses Date.UTC for day arithmetic and nothing else from Date", () => {
    const uses = code.match(/\bDate\.[A-Za-z]+/g) || [];
    expect([...new Set(uses)]).toEqual(["Date.UTC"]);
  });
});
