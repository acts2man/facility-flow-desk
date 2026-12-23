import { describe, it, expect, vi, beforeEach } from "vitest";

const { rpc, lapse, billingUpdate } = vi.hoisted(() => ({
  rpc: vi.fn(),
  lapse: { filter: vi.fn(), create: vi.fn() },
  billingUpdate: vi.fn(),
}));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a), from: vi.fn(), storage: {} } }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { CoverageLapseEvent: lapse, BillingProfile: { update: (...a) => billingUpdate(...a) } } },
}));

import { recordLapsedCheck, ensureOpenLapseEvent } from "@/lib/weeklyInsuranceCheckApi";

const RES = "027fb739-2ee6-45e5-80b9-c69c65991b16";
const base = { residentId: RES, screenshotPath: "2026-11-30/x/y.png", note: "", lapseStartDate: "2026-11-25", userEmail: "a@b.c" };

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: "check-1", error: null });
  lapse.filter.mockReset().mockResolvedValue([]);
  lapse.create.mockReset().mockResolvedValue({ id: "evt-1" });
  billingUpdate.mockReset();
});

describe("Lapsed check from the weekly page", () => {
  it("creates the lapse event with the entered date, then links it in the RPC", async () => {
    await recordLapsedCheck(base);
    const arg = lapse.create.mock.calls[0][0];
    expect(arg).toMatchObject({ resident_id: RES, lapse_start_date: "2026-11-25", status: "open", paused_billing: false });
    expect(rpc).toHaveBeenCalledWith("record_weekly_insurance_check", expect.objectContaining({
      p_resident_id: RES, p_outcome: "lapsed", p_lapse_event_id: "evt-1",
    }));
  });

  it("never updates a billing profile", async () => {
    await recordLapsedCheck(base);
    expect(billingUpdate).not.toHaveBeenCalled();
  });

  it("reuses an open lapse event instead of creating a second", async () => {
    lapse.filter.mockResolvedValue([{ id: "evt-open" }]);
    await recordLapsedCheck(base);
    expect(lapse.create).not.toHaveBeenCalled();
    expect(rpc.mock.calls[0][1].p_lapse_event_id).toBe("evt-open");
  });

  it("a failed RPC leaves one event; the retry reuses it", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error("boom") });
    await expect(recordLapsedCheck(base)).rejects.toThrow("boom");
    expect(lapse.create).toHaveBeenCalledTimes(1);
    lapse.filter.mockResolvedValue([{ id: "evt-1" }]);
    await recordLapsedCheck(base);
    expect(lapse.create).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[1][1].p_lapse_event_id).toBe("evt-1");
  });

  it("looks only for this resident's open events", async () => {
    await ensureOpenLapseEvent(base);
    expect(lapse.filter).toHaveBeenCalledWith({ resident_id: RES, status: "open" });
  });
});
