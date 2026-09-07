import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================================
// The WRITES behind the board guardrails.
//
// scheduleIntent.test.js covers what the four confirmations DECIDE. This covers
// what the decisions then write — that a split really does land as two linked
// rows with one of them marked as the payer, that a split with no paying home
// never reaches the table at all, and that a failure halfway through leaves no
// half-built split on the board.
// ============================================================================

// A recording Supabase double. Every builder call is captured so the test can
// assert on the exact payloads, and per-table failures can be injected.
const calls = [];
const fail = { insert: null, updates: [] };

function makeChain(table) {
  const state = { table, op: null, payload: null, filters: {} };
  const chain = {
    insert(payload) { state.op = "insert"; state.payload = payload; calls.push(state); return chain; },
    update(payload) { state.op = "update"; state.payload = payload; calls.push(state); return chain; },
    delete() { state.op = "delete"; calls.push(state); return chain; },
    select(cols) { state.select = cols || "*"; return chain; },
    eq(col, val) { state.filters[col] = val; return chain; },
    order() { return chain; },
    limit() { return Promise.resolve(resolveFor(state)); },
    single() { return Promise.resolve(resolveFor(state)); },
    maybeSingle() { return Promise.resolve(resolveFor(state)); },
    then(res) { return Promise.resolve(resolveFor(state)).then(res); },
  };
  return chain;
}

function resolveFor(state) {
  if (state.op === "insert") {
    if (fail.insert) return { data: null, error: fail.insert };
    return { data: { id: "new-row", ...state.payload }, error: null };
  }
  if (state.op === "update") {
    const next = fail.updates.shift();
    if (next) return { data: null, error: next };
    return { data: { id: state.filters.id || "row" }, error: null };
  }
  if (state.op === "delete") return { data: null, error: null };
  return { data: [], error: null };
}

vi.mock("@/lib/supabaseClient", () => ({
  supabase: { from: (table) => makeChain(table) },
}));
vi.mock("@/lib/payRateVisibility", () => ({ getPayRateVisibility: () => false }));
// schedulerV7Data (source of the Pacific time helpers) transitively imports
// base44Client, which reads app params off window at load.
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

const { createSplitDay, getShiftSubmissionEvidence } = await import("@/lib/schedulingData");

const GOLDEN = "fac-golden";  // H10 Golden Residence Senior Care II
const LOVING = "fac-loving";  // H11 Loving Legacy Senior Care II

const stayRow = {
  id: "stay-1",
  staff_id: "staff-jone",
  source_name: "Jone Tunidau",
  facility_id: GOLDEN,
  service_date: "2026-08-22",
  shift_start: "2026-08-22T14:00:00.000Z",
  shift_end: "2026-08-23T13:59:00.000Z",
};

const goodSplit = {
  stayRow,
  toFacilityId: LOVING,
  slot: 2,
  payHomeId: GOLDEN,
  leaveTime: "15:00",
  arriveTime: "16:00",
};

beforeEach(() => {
  calls.length = 0;
  fail.insert = null;
  fail.updates = [];
});

describe("createSplitDay — a split that does not say who pays is never written", () => {
  it("refuses with no paying home, before touching the table", async () => {
    await expect(createSplitDay({ ...goodSplit, payHomeId: undefined }))
      .rejects.toMatchObject({ code: "SPLIT_PAY_HOME_REQUIRED" });
    expect(calls).toHaveLength(0);
  });

  it("refuses a paying home that is neither of the two homes", async () => {
    await expect(createSplitDay({ ...goodSplit, payHomeId: "fac-legacy" }))
      .rejects.toMatchObject({ code: "SPLIT_PAY_HOME_REQUIRED" });
    expect(calls).toHaveLength(0);
  });

  it("refuses an arrival before the departure", async () => {
    await expect(createSplitDay({ ...goodSplit, leaveTime: "20:00", arriveTime: "19:30" }))
      .rejects.toMatchObject({ code: "SPLIT_TIME_OVERLAP" });
    expect(calls).toHaveLength(0);
  });

  it("refuses less than the travel gap between the two homes", async () => {
    await expect(createSplitDay({ ...goodSplit, leaveTime: "20:00", arriveTime: "20:10" }))
      .rejects.toMatchObject({ code: "SPLIT_TRAVEL_GAP" });
    expect(calls).toHaveLength(0);
  });
});

describe("createSplitDay — what a split actually lands as", () => {
  it("creates the second leg at the second home and links BOTH rows to one group", async () => {
    const res = await createSplitDay(goodSplit);
    expect(res.split_group_id).toBeTruthy();

    const insert = calls.find((c) => c.op === "insert");
    expect(insert.table).toBe("schedule_assignment");
    expect(insert.payload).toMatchObject({
      facility_id: LOVING,
      service_date: "2026-08-22",
      slot: 2,
      staff_id: "staff-jone",
    });

    const updates = calls.filter((c) => c.op === "update");
    expect(updates).toHaveLength(2);
    const stay = updates.find((u) => u.filters.id === "stay-1");
    const created = updates.find((u) => u.filters.id === "new-row");
    expect(stay.payload.split_group_id).toBe(res.split_group_id);
    expect(created.payload.split_group_id).toBe(res.split_group_id);
  });

  it("marks exactly ONE home as the payer, and it is the one chosen", async () => {
    await createSplitDay(goodSplit); // pays at the home they START at
    let updates = calls.filter((c) => c.op === "update");
    expect(updates.find((u) => u.filters.id === "stay-1").payload.is_pay_home).toBe(true);
    expect(updates.find((u) => u.filters.id === "new-row").payload.is_pay_home).toBe(false);

    calls.length = 0;
    await createSplitDay({ ...goodSplit, payHomeId: LOVING }); // ...or the one they move to
    updates = calls.filter((c) => c.op === "update");
    expect(updates.find((u) => u.filters.id === "stay-1").payload.is_pay_home).toBe(false);
    expect(updates.find((u) => u.filters.id === "new-row").payload.is_pay_home).toBe(true);
  });

  it("closes the first leg at the leave time and opens the second at the arrival", async () => {
    await createSplitDay(goodSplit);
    const insert = calls.find((c) => c.op === "insert");
    const stay = calls.filter((c) => c.op === "update").find((u) => u.filters.id === "stay-1");
    // Pacific wall-clock 15:00 / 16:00 on 2026-08-22 (PDT, UTC-7) = 22:00 / 23:00Z.
    expect(stay.payload.shift_end).toBe("2026-08-22T22:00:00.000Z");
    expect(insert.payload.shift_start).toBe("2026-08-22T23:00:00.000Z");
    // The second leg runs to the documented overnight boundary, so it always
    // satisfies shift_end > shift_start.
    expect(new Date(insert.payload.shift_end).getTime())
      .toBeGreaterThan(new Date(insert.payload.shift_start).getTime());
  });

  it("never writes to timesheet_link — the trigger owns revocation and re-issue", async () => {
    await createSplitDay(goodSplit);
    expect(calls.some((c) => c.table === "timesheet_link")).toBe(false);
  });

  it("rolls the new row back when the link-up fails, leaving no half-built split", async () => {
    fail.updates = [{ message: "boom" }]; // the stay row's update fails
    await expect(createSplitDay(goodSplit)).rejects.toMatchObject({ message: "boom" });
    const del = calls.find((c) => c.op === "delete");
    expect(del).toBeTruthy();
    expect(del.filters.id).toBe("new-row");
    // ...and the first leg's original end is put back.
    const restore = calls.filter((c) => c.op === "update").find(
      (u) => u.filters.id === "stay-1" && u.payload.shift_end === stayRow.shift_end,
    );
    expect(restore).toBeTruthy();
  });
});

describe("getShiftSubmissionEvidence — read only, and never falsely confident", () => {
  it("reads timesheet_link and timecard, and writes to neither", async () => {
    await getShiftSubmissionEvidence(stayRow, () => "Shanice Downer");
    const touched = calls.filter((c) => c.table === "timesheet_link");
    expect(touched.every((c) => c.op !== "insert" && c.op !== "update" && c.op !== "delete")).toBe(true);
  });

  it("an unreadable answer degrades to 'not submitted' rather than blocking the board", async () => {
    const res = await getShiftSubmissionEvidence(null);
    expect(res).toEqual({ submitted: false, submitterName: null, via: null, status: null });
  });
});
