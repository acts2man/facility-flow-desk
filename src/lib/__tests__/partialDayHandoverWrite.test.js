import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================================
// applyPartialDayHandover — the WRITE path, against a stub Supabase client.
//
// This is the Aug 1 2026 Home 10 incident reproduced end to end in code:
// Merelisoni 7:00 AM–5:00 PM, Gabriela brought in urgently at 5:00 PM for
// 5:00 PM–6:59 AM. It asserts the EXACT payloads that reach the table — the real
// instants, the required audit note, breaks inside each caregiver's own hours,
// and breaks_manual riding in the SAME update so trg_stagger_breaks cannot put
// the day pattern back over them.
//
// It also asserts what must NOT be written: nothing pay-related, ever.
// ============================================================================

const captured = [];
let periodRow = { period_start: "2026-07-25", period_end: "2026-08-07", status: "open", lock_at: null };
let timecardRows = [];
let failSecondUpdate = false;

// A chainable stub matching the exact call shapes schedulingData.js uses.
function makeQuery(table) {
  const state = { table, op: "select", payload: null, id: null };
  const settle = () => {
    if (state.table === "pay_period") return { data: periodRow ? [periodRow] : [], error: null };
    if (state.table === "timecard") return { data: timecardRows, error: null };
    if (state.op === "update") {
      const isSecond = captured.filter((c) => c.op === "update").length === 1;
      captured.push({ op: "update", table: state.table, id: state.id, payload: state.payload });
      if (failSecondUpdate && isSecond) return { data: null, error: { message: "boom" } };
      return { data: { id: state.id, ...state.payload }, error: null };
    }
    return { data: [], error: null };
  };
  const api = {
    select: () => api,
    eq: (k, v) => { if (k === "id") state.id = v; return api; },
    lte: () => api,
    gte: () => api,
    limit: () => api,
    update: (p) => { state.op = "update"; state.payload = p; return api; },
    single: () => api,
    then: (res, rej) => Promise.resolve(settle()).then(res, rej),
  };
  return api;
}

vi.mock("@/lib/supabaseClient", () => ({
  supabase: { from: (table) => makeQuery(table) },
}));
// schedulingData reaches schedulerV7Data → base44Client, which touches `window`
// on import. Only its pure Pacific time helpers are used here, so stub the
// browser-only client out and keep the real (DST-safe) timestamp maths.
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

const { applyPartialDayHandover, getHandoverBlockers } = await import("@/lib/schedulingData");

// The cell as it stood before the fix: BOTH caregivers on a full live-in day.
// 2026-08-01 is PDT (UTC-7), so 07:00 PT = 14:00Z.
const baseFirst = {
  id: "row-merelisoni",
  facility_id: "home-10",
  service_date: "2026-08-01",
  slot: 1,
  staff_id: "staff-m",
  source_name: "Merelisoni Mataitoga",
  shift_start: "2026-08-01T14:00:00.000Z",
  shift_end: "2026-08-02T13:59:00.000Z",
  note: null,
  break_1_start: "08:30", break_1_end: "09:30",
  break_2_start: "13:00", break_2_end: "14:00",
  break_3_start: "17:00", break_3_end: "18:00",
  breaks_manual: false,
};
const baseSecond = {
  ...baseFirst,
  id: "row-gabriela",
  slot: 2,
  staff_id: "staff-g",
  source_name: "Gabriela Enriquez",
  break_1_start: "09:30", break_1_end: "10:30",
  break_2_start: "14:00", break_2_end: "15:00",
  break_3_start: "18:00", break_3_end: "19:00",
};

const run = (over = {}) =>
  applyPartialDayHandover({
    serviceDate: "2026-08-01",
    first: baseFirst,
    second: baseSecond,
    handoverTime: "17:00",
    reason: "brought in urgently — nobody else was available",
    firstBreaks: [{ start: "10:00", end: "11:00" }, { start: "13:00", end: "14:00" }],
    secondBreaks: [
      { start: "20:00", end: "21:00" },
      { start: "23:30", end: "00:30" },
      { start: "03:00", end: "04:00" },
    ],
    userId: "user-troy",
    nameFor: (r) => r.source_name,
    ...over,
  });

beforeEach(() => {
  captured.length = 0;
  periodRow = { period_start: "2026-07-25", period_end: "2026-08-07", status: "open", lock_at: null };
  timecardRows = [];
  failSecondUpdate = false;
});

describe("applyPartialDayHandover — Aug 1 2026, Home 10", () => {
  it("writes each caregiver's REAL hours, contiguous and with no overlap", async () => {
    await run();
    const [first, second] = captured.filter((c) => c.op === "update");
    expect(first.id).toBe("row-merelisoni");
    expect(first.payload.shift_start).toBe("2026-08-01T14:00:00.000Z"); // 7:00 AM PT
    expect(first.payload.shift_end).toBe("2026-08-02T00:00:00.000Z"); // 5:00 PM PT
    expect(second.id).toBe("row-gabriela");
    expect(second.payload.shift_start).toBe("2026-08-02T00:00:00.000Z"); // 5:00 PM PT
    expect(second.payload.shift_end).toBe("2026-08-02T13:59:00.000Z"); // 6:59 AM PT next day
    // The handover instant is the SAME moment on both rows: no gap, no double-cover.
    expect(second.payload.shift_start).toBe(first.payload.shift_end);
    // shift_end > shift_start on both (the chk_shift_order constraint).
    expect(new Date(first.payload.shift_end) > new Date(first.payload.shift_start)).toBe(true);
    expect(new Date(second.payload.shift_end) > new Date(second.payload.shift_start)).toBe(true);
  });

  it("records the reason on BOTH notes with the audit prefix", async () => {
    await run();
    const updates = captured.filter((c) => c.op === "update");
    updates.forEach((u) => {
      expect(u.payload.note).toBe(
        "PARTIAL DAY / HANDOVER at 5:00 PM — brought in urgently — nobody else was available",
      );
    });
  });

  it("refuses to write anything without a reason", async () => {
    await expect(run({ reason: "   " })).rejects.toThrow(/reason is required/i);
    expect(captured.filter((c) => c.op === "update")).toHaveLength(0);
  });

  it("puts each caregiver's breaks inside their OWN hours and pins them manual", async () => {
    await run();
    const [first, second] = captured.filter((c) => c.op === "update");
    expect(first.payload).toMatchObject({
      break_1_start: "10:00", break_1_end: "11:00",
      break_2_start: "13:00", break_2_end: "14:00",
      break_3_start: null, break_3_end: null, // the shorter leg drops the third
      breaks_manual: true,
      breaks_manual_by: "user-troy",
    });
    // The night caregiver gets NIGHT breaks — never a 9:00 AM one.
    expect(second.payload).toMatchObject({
      break_1_start: "20:00", break_1_end: "21:00",
      break_2_start: "23:30", break_2_end: "00:30",
      break_3_start: "03:00", break_3_end: "04:00",
      breaks_manual: true,
    });
    // breaks_manual travels in the SAME update as the times — the auto-stagger
    // trigger fires after every write and would otherwise overwrite them.
    expect(Object.keys(first.payload)).toEqual(expect.arrayContaining(["shift_end", "breaks_manual"]));
    expect(first.payload.breaks_manual_reason).toMatch(/^PARTIAL DAY \/ HANDOVER at 5:00 PM/);
  });

  it("rejects a break that falls outside the caregiver's hours", async () => {
    // The exact bug: a 9:00 AM break shown to someone who worked 5 PM–7 AM.
    await expect(run({ secondBreaks: [{ start: "09:00", end: "10:00" }] }))
      .rejects.toThrow(/runs past the end of this caregiver's hours/);
    expect(captured.filter((c) => c.op === "update")).toHaveLength(0);
  });

  it("never writes anything pay-related", async () => {
    await run();
    captured.filter((c) => c.op === "update").forEach((u) => {
      const keys = Object.keys(u.payload);
      ["pay_days", "pay_rate", "rate", "amount", "payout", "is_pay_home", "daily_rate"].forEach((banned) => {
        expect(keys).not.toContain(banned);
      });
    });
  });

  it("leaves the split-shift columns strictly alone", async () => {
    await run();
    captured.filter((c) => c.op === "update").forEach((u) => {
      expect(Object.keys(u.payload)).not.toContain("split_group_id");
      expect(Object.keys(u.payload)).not.toContain("is_pay_home");
    });
  });
});

describe("the guards refuse, with a reason", () => {
  it("blocks a locked pay period", async () => {
    periodRow = { period_start: "2026-07-25", period_end: "2026-08-07", status: "locked", lock_at: "2026-08-09T13:59:00Z" };
    await expect(run()).rejects.toThrow(/locked/i);
    expect(captured.filter((c) => c.op === "update")).toHaveLength(0);
    const { blockers } = await getHandoverBlockers({
      rows: [baseFirst, baseSecond], serviceDate: "2026-08-01", nameFor: (r) => r.source_name,
    });
    expect(blockers.map((b) => b.kind)).toContain("period_locked");
  });

  it("blocks a caregiver who already submitted their hours, and names them", async () => {
    timecardRows = [{ id: "tc-1" }];
    await expect(run()).rejects.toThrow(/already submitted their hours/i);
    expect(captured.filter((c) => c.op === "update")).toHaveLength(0);
    const { blockers } = await getHandoverBlockers({
      rows: [baseFirst], serviceDate: "2026-08-01", nameFor: (r) => r.source_name,
    });
    expect(blockers[0].kind).toBe("timecard_submitted");
    expect(blockers[0].message).toMatch(/Merelisoni Mataitoga/);
  });

  it("refuses a handover time that does not divide the day", async () => {
    await expect(run({ handoverTime: "07:00" })).rejects.toThrow(/start of the day/);
    expect(captured.filter((c) => c.op === "update")).toHaveLength(0);
  });

  it("refuses two rows from different homes or different days", async () => {
    await expect(run({ second: { ...baseSecond, facility_id: "home-11" } }))
      .rejects.toThrow(/same home on the same day/);
    await expect(run({ second: baseFirst })).rejects.toThrow(/two different caregivers/);
  });
});

describe("a failed second write never leaves the day half-divided", () => {
  it("restores the first row exactly", async () => {
    failSecondUpdate = true;
    await expect(run()).rejects.toBeTruthy();
    const updates = captured.filter((c) => c.op === "update");
    expect(updates).toHaveLength(3); // first, failed second, rollback of first
    const rollback = updates[2];
    expect(rollback.id).toBe("row-merelisoni");
    expect(rollback.payload.shift_start).toBe(baseFirst.shift_start);
    expect(rollback.payload.shift_end).toBe(baseFirst.shift_end);
    expect(rollback.payload.note).toBeNull();
    expect(rollback.payload.breaks_manual).toBe(false);
    expect(rollback.payload.break_1_start).toBe("08:30");
    expect(rollback.payload.break_3_start).toBe("17:00");
  });
});
