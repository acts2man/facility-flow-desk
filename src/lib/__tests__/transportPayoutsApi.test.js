// The drivers' paying-company lookup. A real failure must THROW (so the page can show
// its warning); only "that database function does not exist yet" is a quiet result.
import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
const { fetchDriverPayInfo, isMissingFunctionError } = await import("../transportPayoutsApi");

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
