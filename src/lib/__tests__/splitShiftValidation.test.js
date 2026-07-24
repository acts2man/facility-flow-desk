import { describe, it, expect, vi } from "vitest";

// markDayAsSplit validates the handover times BEFORE any write, so a chain that
// always succeeds is enough to exercise both the reject and the accept paths.
vi.mock("@/lib/supabaseClient", () => {
  const ok = { data: { id: "x" }, error: null };
  const chain = {
    update: () => chain,
    eq: () => chain,
    select: () => chain,
    single: () => Promise.resolve(ok),
  };
  return { supabase: { from: () => chain } };
});
vi.mock("@/lib/payRateVisibility", () => ({ getPayRateVisibility: () => false }));
// schedulerV7Data (source of the time helpers) transitively imports base44Client,
// which reads app params off window at load — stub it so nothing reaches window.
vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

import { markDayAsSplit } from "@/lib/schedulingData";

const base = { payAssignmentId: "p1", moveAssignmentId: "m1", serviceDate: "2026-07-24" };

describe("markDayAsSplit — handover time validation", () => {
  it("rejects an arrival EARLIER than the departure (overlap)", async () => {
    await expect(
      markDayAsSplit({ ...base, leaveTime: "20:00", arriveTime: "19:30" }),
    ).rejects.toMatchObject({ code: "SPLIT_TIME_OVERLAP" });
  });

  it("rejects the SAME instant at both homes (the bug)", async () => {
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

  it("accepts a comfortable gap", async () => {
    const res = await markDayAsSplit({ ...base, leaveTime: "07:00", arriveTime: "20:00" });
    expect(res.split_group_id).toBeTruthy();
  });
});
