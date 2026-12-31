import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { groupMcPlans, sumMcPlans, mcPlanCanApply, mcMemoName, applyMcPlan, mcPlanPickable, applyMcPick, mcPlanTransferable, startMcTransfer } from "@/lib/mcDepositPosting";

const MIG = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261225211700_mastercare_deposit_posting.sql"), "utf8");

describe("MasterCare deposit plans", () => {
  const plans = [
    { action: "post_new", amount: 100.1, plan_key: "a", bank_transaction_id: "1" },
    { action: "link_existing", amount: 50, plan_key: "b", bank_transaction_id: "2" },
    { action: "hold", amount: 20, reason: "x" },
    { action: "done", amount: 9 },
  ];
  it("groups and drops done rows", () => {
    const g = groupMcPlans(plans);
    expect(g.post_new).toHaveLength(1);
    expect(g.link_existing).toHaveLength(1);
    expect(g.hold).toHaveLength(1);
    expect(sumMcPlans(plans.slice(0, 2))).toBe(150.1);
  });
  it("only post / link with a key can be applied", () => {
    expect(mcPlanCanApply(plans[0])).toBe(true);
    expect(mcPlanCanApply(plans[2])).toBe(false);
    expect(mcPlanCanApply({ action: "post_new" })).toBe(false);
  });
  it("memo name", () => {
    expect(mcMemoName({ memo: { initial: "A", surname: "Moore" } })).toBe("A Moore");
    expect(mcMemoName({})).toBe("(no name in memo)");
  });
  it("runs a dry run before the real call and stops when it is refused", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { ok: false, error: "changed" } });
    const r = await applyMcPlan({ rpc }, plans[0]);
    expect(r).toEqual({ ok: false, error: "changed" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1].p_dry_run).toBe(true);
  });
  it("posts after a clean dry run", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { ok: true, dry_run: true } })
      .mockResolvedValueOnce({ data: { ok: true, payment_id: "p" } });
    const r = await applyMcPlan({ rpc }, plans[0]);
    expect(r.ok).toBe(true);
    expect(rpc.mock.calls[1][1].p_dry_run).toBe(false);
  });
});

describe("migration safety properties", () => {
  it("auto posting ships off and only takes high-confidence bank-feed rows", () => {
    expect(MIG).toMatch(/'mc_deposit_autopost'\), 'off'\) <> 'on'/);
    expect(MIG).toMatch(/b\.source = 'plaid'/);
    expect(MIG).toMatch(/v_plan->>'confidence' <> 'high'/);
    expect(MIG).toMatch(/perform cron\.alter_job\(v_jobid, active := false\)/);
  });
  it("posts only into the same company and refuses a changed plan", () => {
    expect(MIG).toMatch(/and i\.llc_id = d\.llc_id/);
    expect(MIG).toMatch(/This deposit changed since it was shown/);
  });
  it("the plan, inner apply and auto run are closed to signed-in users", () => {
    expect(MIG).toMatch(/revoke all on function public\.mc_deposit_plan\(uuid\) from public, anon, authenticated/);
    expect(MIG).toMatch(/revoke all on function public\.mc_deposit_apply__impl\(uuid, text, boolean, boolean\) from public, anon, authenticated/);
    expect(MIG).toMatch(/revoke all on function public\.mc_deposit_autopost_run\(boolean\) from public, anon, authenticated/);
  });
});

describe("picking the invoice for a held deposit", () => {
  const PICK = fs.readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261227160500_mc_deposit_pick_invoice.sql"), "utf8");
  const held = { action: "hold", bank_transaction_id: "9", amount: 10,
    candidate_invoices: [{ invoice_id: "i1", invoice_number: "A-1" }, { invoice_id: "i2", invoice_number: "A-2" }] };
  it("only a hold listing several possible invoices is pickable", () => {
    expect(mcPlanPickable(held)).toBe(true);
    expect(mcPlanPickable({ action: "hold", reason: "needs an intercompany transfer" })).toBe(false);
    expect(mcPlanPickable({ ...held, action: "post_new" })).toBe(false);
  });
  it("refuses an invoice that is not in the list without calling the database", async () => {
    const rpc = vi.fn();
    expect((await applyMcPick({ rpc }, held, "zz")).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("dry run first, then the real call", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true } });
    expect((await applyMcPick({ rpc }, held, "i2")).ok).toBe(true);
    expect(rpc.mock.calls.map((c) => [c[0], c[1].p_dry_run, c[1].p_invoice_id])).toEqual([
      ["mc_deposit_apply_pick", true, "i2"], ["mc_deposit_apply_pick", false, "i2"]]);
  });
  it("stops when the dry run is refused", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: { ok: false, error: "changed" } });
    expect(await applyMcPick({ rpc }, held, "i1")).toEqual({ ok: false, error: "changed" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("the migration keeps picks away from the automatic run and checks money access", () => {
    expect(PICK).toMatch(/A pick is never automatic/);
    expect(PICK).toMatch(/money_rpc_caller_ok\('money'\)/);
    expect(PICK).toMatch(/p_dry_run boolean default true/);
    expect(PICK).toMatch(/revoke all on function public\.mc_deposit_apply_pick\(uuid, uuid, boolean\) from public, anon/);
  });
});

const XFER = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20270103203100_mc_deposit_wrong_company_transfer.sql"), "utf8");

describe("Wrong-company MasterCare deposit -> intercompany transfer", () => {
  const held = { action: "hold", bank_transaction_id: "9", amount: 10, llc_id: "LLC-B",
    transfer_invoices: [{ invoice_id: "i1", invoice_number: "A-1", llc_id: "LLC-A" }] };
  it("only a hold listing transfer invoices gets the button", () => {
    expect(mcPlanTransferable(held)).toBe(true);
    expect(mcPlanTransferable({ ...held, transfer_invoices: [] })).toBe(false);
    expect(mcPlanTransferable({ ...held, action: "transfer" })).toBe(false);
    expect(mcPlanTransferable({ action: "hold", candidate_invoices: [{ invoice_id: "i1" }, { invoice_id: "i2" }] })).toBe(false);
  });
  it("groups started transfers on their own", () => {
    expect(groupMcPlans([{ action: "transfer" }]).transfer).toHaveLength(1);
  });
  it("refuses an invoice that is not in the list without calling the database", async () => {
    const rpc = vi.fn();
    expect((await startMcTransfer({ rpc }, held, "zz")).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("dry run first, then the real call", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true } });
    expect((await startMcTransfer({ rpc }, held, "i1")).ok).toBe(true);
    expect(rpc.mock.calls.map((c) => [c[0], c[1].p_dry_run, c[1].p_invoice_id])).toEqual([
      ["mc_deposit_start_transfer", true, "i1"], ["mc_deposit_start_transfer", false, "i1"]]);
  });
  it("stops when the dry run is refused", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: { ok: false, error: "changed" } });
    expect(await startMcTransfer({ rpc }, held, "i1")).toEqual({ ok: false, error: "changed" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("the migration checks money access, defaults to a dry run and posts no payment", () => {
    expect(XFER).toMatch(/money_rpc_caller_ok\('money'\)/);
    expect(XFER).toMatch(/p_dry_run boolean default true/);
    expect(XFER).toMatch(/revoke all on function public\.mc_deposit_start_transfer\(uuid, uuid, boolean\) from public, anon/);
    expect(XFER).not.toMatch(/insert into public\.accounting_payment/);
    expect(XFER).not.toMatch(/update public\.accounting_invoice/);
  });
  it("keys the button on the plan's own wrong-company wording", () => {
    const PLAN = fs.readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/20261227153100_mc_deposit_ambiguous_month_hold.sql"), "utf8");
    const reason = XFER.match(/select '([^']+)'::text/)[1];
    expect(PLAN).toContain(`then '${reason}'`);
  });
});
