import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  contractLaborPayeeError, formatPayPeriod, safeLaborCheckResult, LABOR_CHECK_RESULT_KEYS, isContractLaborCategory,
} from "@/lib/laborCheck";

const root = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(path.join(root, "supabase/migrations/20261231183100_labor_check_from_check_register.sql"), "utf8");
const PAGE = fs.readFileSync(path.join(root, "src/pages/CheckRegister.jsx"), "utf8");
const API = fs.readFileSync(path.join(root, "src/lib/laborCheckApi.js"), "utf8");

const cats = [{ id: "c320", code: "320" }, { id: "c500", code: "500" }];

describe("320 Contract Labor needs a worker payee", () => {
  it("refuses a non-worker payee coded to 320", () => {
    expect(contractLaborPayeeError({ allocations: [{ expense_category_id: "c320" }], gridCategories: cats, vendor: { id: "v" }, isRefund: false }))
      .toMatch(/must be paid to a worker/);
  });
  it("refuses with no payee at all", () => {
    expect(contractLaborPayeeError({ allocations: [{ expense_category_id: "c500" }, { expense_category_id: "c320" }], gridCategories: cats, vendor: null })).not.toBeNull();
  });
  it("allows a worker payee, other categories and refunds", () => {
    expect(contractLaborPayeeError({ allocations: [{ expense_category_id: "c320" }], gridCategories: cats, vendor: { staff_id: "s" } })).toBeNull();
    expect(contractLaborPayeeError({ allocations: [{ expense_category_id: "c500" }], gridCategories: cats, vendor: { id: "v" } })).toBeNull();
    expect(contractLaborPayeeError({ allocations: [{ expense_category_id: "c320" }], gridCategories: cats, vendor: null, isRefund: true })).toBeNull();
  });
  it("matches the code with spaces or as a number", () => {
    expect(isContractLaborCategory({ code: " 320 " })).toBe(true);
    expect(isContractLaborCategory({ code: 320 })).toBe(true);
    expect(isContractLaborCategory({ code: "3200" })).toBe(false);
  });
});

describe("no rate, day count or gross reaches the screen", () => {
  it("drops everything but the allowed keys", () => {
    const r = safeLaborCheckResult({ ok: true, amount: 800, rate: 150, days: 5, gross: 750, loan_deduction: 0, worker: "W" });
    expect(r).toEqual({ ok: true, amount: 800, worker: "W" });
  });
  it("the allowed keys name no pay detail", () => {
    for (const k of LABOR_CHECK_RESULT_KEYS) expect(k).not.toMatch(/rate|day|gross|loan|adjust/);
  });
  it("the database answer builds no rate, days or gross key", () => {
    const body = MIG.slice(MIG.indexOf("function public.record_labor_check("));
    const builds = [...body.matchAll(/jsonb_build_object\(([\s\S]*?)\);/g)].map(m => m[1]).join(" ");
    for (const k of ["'rate'", "'days'", "'gross'", "'loan_deduction'", "'adjustments'"]) expect(builds).not.toContain(k);
  });
  it("the mismatch message gives no number", () => {
    expect(MIG).toContain("This amount does not match the checks-to-cut list for this worker, company and pay period. Check the list, or ask Leadership.");
  });
  it("the screen calls only the two database functions and pipes the answer through the filter", () => {
    expect([...API.matchAll(/rpc\("([a-z_]+)"/g)].map(m => m[1]).sort()).toEqual(["labor_check_periods", "record_labor_check"]);
    expect(API).toContain("safeLaborCheckResult(data)");
    expect(PAGE).not.toMatch(/done\.(rate|days|gross)|preview\.(rate|days|gross)/);
  });
  it("formats the period like the memo", () => {
    expect(formatPayPeriod({ period_start: "2026-12-12", period_end: "2026-12-25" })).toBe("12/12/26-12/25/26");
  });
});

describe("migration safety", () => {
  it("the shared cores are callable by no client", () => {
    for (const fn of ["_record_contractor_payment_core", "_void_contractor_payment_core"]) {
      expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${fn}[\\s\\S]*?from public, anon, authenticated, service_role`));
    }
  });
  it("the existing wrappers keep their payroll gate", () => {
    expect(MIG).toContain("Not authorized to record contractor payments");
    expect(MIG).toContain("Not authorized to void contractor payments");
  });
  it("has no bypass switch", () => {
    expect(MIG).not.toMatch(/current_setting\('app\./);
  });
  it("record_labor_check is a dry run by default and refuses anon", () => {
    expect(MIG).toMatch(/p_dry_run\s+boolean\s+default\s+true/i);
    expect(MIG).toMatch(/revoke all on function public\.record_labor_check[\s\S]*?from public, anon/);
  });
  it("the log table is locked", () => {
    expect(MIG).toMatch(/alter table public\.labor_check_log enable row level security/);
    expect(MIG).toMatch(/revoke all on table public\.labor_check_log from public, anon, authenticated, service_role/);
  });
  it("the Check Register void reverts the payout, deferred so a Payments-page void is not counted twice", () => {
    expect(MIG).toMatch(/create constraint trigger trg_check_register_labor_void[\s\S]*?deferrable initially deferred/);
  });
  it("the Payments screen refuses a payout already logged as a check, under the same lock", () => {
    expect(MIG).toMatch(/already logged as a check in Check Register/);
    expect((MIG.match(/hashtextextended\('labor_check:'/g) || []).length).toBe(2);
  });
  it("one save at a time per bank and check number", () => {
    expect(MIG).toMatch(/hashtextextended\('check_number:'/);
  });
  it("the database guards direct writes: payment rows, contractor checks, 320 coding, voids", () => {
    expect(MIG).toMatch(/before insert or update or delete on public\.contractor_payment/);
    expect(MIG).toMatch(/before insert or update or delete on public\.check_register/);
    expect(MIG).toMatch(/Contract Labor checks must be paid to a worker/);
    expect(MIG).toMatch(/Only the accountant or payroll can void a payout check/);
  });
  it("the Edit dialog keeps a payout check's own type", () => {
    expect(PAGE).toMatch(/entry\.check_type === "payment" \|\| entry\.check_type === "refund"\) \? checkType : entry\.check_type/);
  });
});
