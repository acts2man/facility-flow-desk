// What the browser sends to record_placement_payout: the call shape that keeps
// the amount out of the client and makes a preview the default.
import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));

import { recordPlacementPayout } from "@/lib/placementPayoutsApi";

const base = { kind: "line", id: "line-1", llcId: "LLC-0014", payDate: "2026-11-18", method: "ach", bankAccountId: "bank-1" };

describe("recordPlacementPayout: the call the browser makes", () => {
  beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: { ok: true }, error: null }); });

  it("is a dry run unless the caller says dryRun: false", async () => {
    await recordPlacementPayout(base);
    expect(rpc.mock.calls[0][1].p_dry_run).toBe(true);
    await recordPlacementPayout({ ...base, dryRun: undefined });
    expect(rpc.mock.calls[1][1].p_dry_run).toBe(true);
    await recordPlacementPayout({ ...base, dryRun: "false" });
    expect(rpc.mock.calls[2][1].p_dry_run).toBe(true);
    await recordPlacementPayout({ ...base, dryRun: false });
    expect(rpc.mock.calls[3][1].p_dry_run).toBe(false);
  });

  it("never sends an amount, even when the caller passes one", async () => {
    await recordPlacementPayout({ ...base, amount: 99999, p_amount: 99999, dryRun: false });
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("record_placement_payout");
    expect(Object.keys(args).sort()).toEqual(
      ["p_bank_account_id", "p_dry_run", "p_id", "p_kind", "p_llc_id", "p_method", "p_notes", "p_pay_date", "p_reference"]);
    expect(JSON.stringify(args)).not.toMatch(/amount|99999/);
  });

  it("trims reference and note, and sends null for blanks", async () => {
    await recordPlacementPayout({ ...base, reference: "  4112 ", notes: "  hi " });
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_reference: "4112", p_notes: "hi" });
    await recordPlacementPayout({ ...base, reference: "", notes: "", bankAccountId: "" });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_reference: null, p_notes: null, p_bank_account_id: null });
  });
});
