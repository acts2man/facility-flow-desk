// The drivers' paying-company lookup. A real failure must THROW (so the page can show
// its warning); only "that database function does not exist yet" is a quiet result.
import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
const { fetchDriverPayInfo, fetchTransportPayoutHistory, isMissingFunctionError } = await import("../transportPayoutsApi");

beforeEach(() => rpc.mockReset());

describe("fetchDriverPayInfo", () => {
  it("calls the SECURITY DEFINER function, not a table, and shapes rows for overrideMap()", async () => {
    rpc.mockResolvedValue({ data: [
      { vendor_id: "v-jim", staff_id: "s-jim", payout_llc_override: "LLC-0004" },
      { vendor_id: "v-x", staff_id: "s-x", payout_llc_override: null },
    ], error: null });
    const r = await fetchDriverPayInfo(["v-jim", "v-x"]);
    expect(rpc).toHaveBeenCalledWith("transport_driver_pay_info", { p_vendor_ids: ["v-jim", "v-x"] });
    expect(r).toEqual({
      live: true,
      staffByVendor: { "v-jim": "s-jim", "v-x": "s-x" },
      overrides: [{ id: "s-jim", payout_llc_override: "LLC-0004" }],
    });
  });
  it("no vendors: nothing to ask", async () => {
    expect(await fetchDriverPayInfo([])).toEqual({ live: true, staffByVendor: {}, overrides: [] });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("function not in the database yet: { live: false }, not an error", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.transport_driver_pay_info(p_vendor_ids) in the schema cache" } });
    expect((await fetchDriverPayInfo(["v"])).live).toBe(false);
    rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "function transport_driver_pay_info(uuid[]) does not exist" } });
    expect((await fetchDriverPayInfo(["v"])).live).toBe(false);
  });
  it("any other failure THROWS (permission, network, server)", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Not authorized" } });
    await expect(fetchDriverPayInfo(["v"])).rejects.toThrow("Not authorized");
    rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } });
    await expect(fetchDriverPayInfo(["v"])).rejects.toThrow("Failed to fetch");
  });
  it("isMissingFunctionError is narrow: a permission error is not 'missing'", () => {
    expect(isMissingFunctionError({ code: "42501", message: "Not authorized" })).toBe(false);
    expect(isMissingFunctionError({ code: "PGRST202", message: "x" })).toBe(true);
  });
});

describe("fetchTransportPayoutHistory (the Paid tab)", () => {
  it("calls the read-only history function and shapes the rows (numbers, rides, recorded flag)", async () => {
    rpc.mockResolvedValue({ data: [
      { payout_id: "p1", pay_date: "2026-11-11", status: "voided", payee_name: "Lux Mobility Inc", paying_llc_id: "LLC-0003", net_amount: "200.00", ride_count: 2, ride_list_recorded: true,
        rides: [{ ride_id: "r1", amount: 140 }, { ride_id: "r2", amount: "60.00" }] },
      { payout_id: "p2", pay_date: "2026-08-31", status: "recorded", payee_name: "Gina Walker", net_amount: 100, ride_count: 0, ride_list_recorded: null, rides: null },
    ], error: null });
    const r = await fetchTransportPayoutHistory();
    expect(rpc).toHaveBeenCalledWith("transport_payout_history", { p_limit: 300 });
    expect(r.live).toBe(true);
    expect(r.payouts[0]).toMatchObject({ net_amount: 200, ride_count: 2, ride_list_recorded: true });
    expect(r.payouts[0].rides.map((x) => x.amount)).toEqual([140, 60]);
    expect(r.payouts[1]).toMatchObject({ ride_list_recorded: false, rides: [] });
  });
  it("function not in the database yet: { live: false }, not an error", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.transport_payout_history(p_limit) in the schema cache" } });
    expect(await fetchTransportPayoutHistory()).toEqual({ live: false, payouts: [] });
  });
  it("any other failure THROWS, so the tab shows its warning instead of an empty list", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Not authorized" } });
    await expect(fetchTransportPayoutHistory()).rejects.toThrow("Not authorized");
  });
});
