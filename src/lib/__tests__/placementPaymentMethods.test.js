// Per-LLC payment info for outside placement companies: the screen's rules match
// migration 20261216072500, and the browser only ever calls the three RPCs.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));

import {
  fetchCompanyPaymentMethods, saveCompanyPaymentMethod, removeCompanyPaymentMethod,
} from "@/lib/placementPayoutsApi";
import {
  COMPANY_PAY_METHODS, groupMethodsByLlc, methodNeedsDetails, paymentMethodBlocker,
} from "@/lib/placementPaymentMethods";

const SQL = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261216072500_placement_company_payment_methods.sql"), "utf8");

describe("method list matches the migration", () => {
  it("same five methods as the table CHECK and the save function", () => {
    const check = SQL.match(/method\s+text not null check \(method in \(([^)]*)\)\)/)[1];
    const sqlMethods = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(COMPANY_PAY_METHODS.map((m) => m.value).sort()).toEqual(sqlMethods);
  });
  it("details required for the same methods", () => {
    const req = SQL.match(/if p_method in \(([^)]*)\) and v_det is null/)[1];
    const sqlReq = [...req.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(COMPANY_PAY_METHODS.filter((m) => m.needsDetails).map((m) => m.value).sort()).toEqual(sqlReq);
  });
  it("table is closed and every function is payout-gated, no anon", () => {
    expect(SQL).toMatch(/enable row level security/);
    expect(SQL).toMatch(/revoke all on table public\.placement_company_payment_method from public, anon, authenticated/);
    expect(SQL).not.toMatch(/create policy/i);
    expect((SQL.match(/if not public\.can_run_payout\(\) then/g) || []).length).toBe(3);
    expect((SQL.match(/from public, anon;/g) || []).length).toBe(3);
    expect(SQL).not.toMatch(/\bdelete from\b/i);
  });
});

describe("rules", () => {
  it("blocker", () => {
    expect(paymentMethodBlocker({ method: "ach" })).toMatch(/paying company/);
    expect(paymentMethodBlocker({ llcId: "LLC-0001", method: "zelle", details: "  " })).toMatch(/details/);
    expect(paymentMethodBlocker({ llcId: "LLC-0001", method: "ach" })).toBeNull();
    expect(methodNeedsDetails("invoice_link")).toBe(true);
  });
  it("groups by LLC with the paying one first", () => {
    const g = groupMethodsByLlc([
      { id: 1, llc_id: "A", llc_name: "Alpha", method: "ach" },
      { id: 2, llc_id: "B", llc_name: "Beta", method: "zelle" },
      { id: 3, llc_id: "A", llc_name: "Alpha", method: "check" },
    ], "B");
    expect(g.map((x) => x.llc_id)).toEqual(["B", "A"]);
    expect(g[0].selected).toBe(true);
    expect(g[1].methods).toHaveLength(2);
    expect(groupMethodsByLlc([], null)).toEqual([]);
  });
});

describe("API calls", () => {
  beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: { ok: true }, error: null }); });
  it("names only the three RPCs with their parameters", async () => {
    await fetchCompanyPaymentMethods("All About Seniors");
    await saveCompanyPaymentMethod({ company: "All About Seniors", llcId: "LLC-0001", method: "zelle", details: " 916 ", note: "" });
    await removeCompanyPaymentMethod("id-1");
    expect(rpc.mock.calls).toEqual([
      ["placement_company_payment_methods", { p_company: "All About Seniors" }],
      ["placement_company_payment_method_save", { p_company: "All About Seniors", p_llc_id: "LLC-0001", p_method: "zelle", p_details: "916", p_note: null, p_id: null }],
      ["placement_company_payment_method_remove", { p_id: "id-1" }],
    ]);
  });
});
