import { describe, it, expect, vi, beforeEach } from "vitest";

// markDayAsSplit validates the handover times BEFORE any write. The chain records
// every update payload so the tests can assert on the exact instants written.
const updates = [];
vi.mock("@/lib/supabaseClient", () => {
  const ok = { data: { id: "x" }, error: null };
  const makeChain = () => {
    const chain = {
      update: (payload) => { updates.push(payload); return chain; },
      eq: () => chain,
      select: () => chain,
      single: () => Promise.resolve(ok),
    };
    return chain;
  };
  return { supabase: { from: () => makeChain() } };
});
vi.mock("@/lib/payRateVisibility", () => ({ getPayRateVisibility: () => false }));
// schedulerV7Data (source of the time helpers) transitively imports base44Client,
// which reads app params off window at load — stub it so nothing reaches window.
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

import { markDayAsSplit, planSplitInstants } from "@/lib/schedulingData";

// A standard live-in day, as stored on production for service_date 2026-10-01:
// 07:00 PT 2026-10-01 → 06:59 PT 2026-10-02 (PDT = UTC-7). It CROSSES MIDNIGHT.
const liveIn = (id) => ({
  id,
  service_date: "2026-10-01",
  shift_start: "2026-10-01T14:00:00.000Z", // 07:00 PT
  shift_end: "2026-10-02T13:59:00.000Z",   // 06:59 PT next day
});
const payRow = liveIn("p1");
const moveRow = liveIn("m1");
const base = { payRow, moveRow };
const ms = (iso) => new Date(iso).getTime();

beforeEach(() => { updates.length = 0; });

describe("markDayAsSplit — handover time validation", () => {
  it("rejects an arrival EARLIER than the departure (overlap)", async () => {
    await expect(
      markDayAsSplit({ ...base, leaveTime: "20:00", arriveTime: "19:30" }),
    ).rejects.toMatchObject({ code: "SPLIT_TIME_OVERLAP" });
    expect(updates).toHaveLength(0);
  });

  it("rejects the SAME instant at both homes", async () => {
    await expect(
      markDayAsSplit({ ...base, leaveTime: "20:00", arriveTime: "20:00" }),
    ).rejects.toMatchObject({ code: "SPLIT_TRAVEL_GAP" });
  });

  it("rejects an arrival less than 15 minutes after departure", async () => {
    await expect(
      markDayAsSplit({ ...base, leaveTime: "20:00", arriveTime: "20:10" }),
    ).rejects.toMatchObject({ code: "SPLIT_TRAVEL_GAP" });
  });

  it("accepts an arrival exactly 15 minutes after departure", async () => {
    const res = await markDayAsSplit({ ...base, leaveTime: "20:00", arriveTime: "20:15" });
    expect(res.split_group_id).toBeTruthy();
  });
});

describe("markDayAsSplit — live-in shift that crosses midnight (chk_shift_order)", () => {
  it("splits at 2:00 PM: both halves ordered, second half keeps the next-day 06:59 end", async () => {
    await markDayAsSplit({ ...base, leaveTime: "14:00", arriveTime: "14:30" });
    const [pay, move] = updates;
    expect(pay.shift_end).toBe("2026-10-01T21:00:00.000Z");   // 14:00 PT on the 1st
    expect(move.shift_start).toBe("2026-10-01T21:30:00.000Z"); // 14:30 PT on the 1st
    expect(move.shift_end).toBe(moveRow.shift_end);            // 06:59 PT on the 2nd
    // Both halves satisfy chk_shift_order (shift_end > shift_start).
    expect(ms(pay.shift_end)).toBeGreaterThan(ms(payRow.shift_start));
    expect(ms(move.shift_end)).toBeGreaterThan(ms(move.shift_start));
  });

  it("splits at 3:00 AM: the moment lands on the FOLLOWING calendar day", async () => {
    await markDayAsSplit({ ...base, leaveTime: "03:00", arriveTime: "03:30" });
    const [pay, move] = updates;
    expect(pay.shift_end).toBe("2026-10-02T10:00:00.000Z");   // 03:00 PT on the 2nd
    expect(move.shift_start).toBe("2026-10-02T10:30:00.000Z"); // 03:30 PT on the 2nd
    expect(move.shift_end).toBe(moveRow.shift_end);
    expect(ms(pay.shift_end)).toBeGreaterThan(ms(payRow.shift_start));
    expect(ms(move.shift_end)).toBeGreaterThan(ms(move.shift_start));
  });

  it("the production case: leave prefilled 06:59 is the END of the shift, refused in plain words", async () => {
    // Before the fix this became 2026-10-01 06:59 on a row starting 07:00 and
    // the database answered with chk_shift_order.
    const err = await markDayAsSplit({ ...base, leaveTime: "06:59", arriveTime: "07:30" }).catch((e) => e);
    expect(err.code).toBe("SPLIT_OUTSIDE_SHIFT");
    expect(err.message).not.toMatch(/chk_|constraint/i);
    expect(updates).toHaveLength(0);
  });

  it("leave before midnight, arrive after it: 45 minutes later, not an overlap", async () => {
    await markDayAsSplit({ ...base, leaveTime: "23:30", arriveTime: "00:15" });
    const [pay, move] = updates;
    expect(pay.shift_end).toBe("2026-10-02T06:30:00.000Z");   // 23:30 PT on the 1st
    expect(move.shift_start).toBe("2026-10-02T07:15:00.000Z"); // 00:15 PT on the 2nd
  });

  it("refuses a leave time at the very start of the shift (zero-length first half)", async () => {
    await expect(
      markDayAsSplit({ ...base, leaveTime: "07:00", arriveTime: "08:00" }),
    ).rejects.toMatchObject({ code: "SPLIT_OUTSIDE_SHIFT" });
    expect(updates).toHaveLength(0);
  });

  it("refuses an arrival after the second home's shift has ended", async () => {
    const shortMove = { ...moveRow, shift_end: "2026-10-01T22:00:00.000Z" }; // 15:00 PT
    const err = await markDayAsSplit({ payRow, moveRow: shortMove, leaveTime: "15:30", arriveTime: "16:00" }).catch((e) => e);
    expect(err.code).toBe("SPLIT_OUTSIDE_SHIFT");
    expect(err.message).toMatch(/outside this shift/);
    expect(updates).toHaveLength(0);
  });

  it("works on a non-7:00 start: 03:00 on an 11:00 start is the next morning", () => {
    const late = { ...payRow, shift_start: "2026-10-01T18:00:00.000Z" }; // 11:00 PT
    const plan = planSplitInstants({ payRow: late, moveRow, leaveTime: "03:00", arriveTime: "03:20" });
    expect(plan.ok).toBe(true);
    expect(plan.leaveTs).toBe("2026-10-02T10:00:00.000Z");
  });

  it("Update split: a pay row already shortened to 14:00 can move its leave later", () => {
    const alreadySplitPay = { ...payRow, shift_end: "2026-10-01T21:00:00.000Z" };
    const plan = planSplitInstants({ payRow: alreadySplitPay, moveRow, leaveTime: "16:00", arriveTime: "16:30" });
    expect(plan.ok).toBe(true);
    expect(plan.leaveTs).toBe("2026-10-01T23:00:00.000Z");
  });

  it("plan never throws and reports missing times plainly", () => {
    expect(planSplitInstants({ payRow, moveRow, leaveTime: "", arriveTime: "14:00" }))
      .toMatchObject({ ok: false, code: "SPLIT_TIME_MISSING" });
  });
});
