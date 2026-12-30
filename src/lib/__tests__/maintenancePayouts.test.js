import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PAY_METHOD_VALUES, normalizePayMethod, payMethodLabel, payMethodOptions, categoryOptions, applyVendorPick, groupQueue, markPaidBlocker,
} from "@/lib/maintenancePayouts";
import { canAccess } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG = read("supabase/migrations/20261231063700_maintenance_payout_queue.sql");

describe("maintenance payout rules", () => {
  it("pay-method list matches every list in the migration", () => {
    const lists = [...MIG.matchAll(/in \(('zelle'[^)]*)\)/g)].map((m) => m[1].replace(/[\s']/g, "").split(","));
    expect(lists.length).toBeGreaterThanOrEqual(3);
    for (const l of lists) expect(l).toEqual(PAY_METHOD_VALUES);
  });

  it("labels and keeps old typed values", () => {
    expect(payMethodLabel("zelle")).toBe("Zelle");
    expect(normalizePayMethod(" Zelle ")).toBe("zelle");
    expect(normalizePayMethod("Zelle to SSC Main")).toBe("Zelle to SSC Main");
    expect(normalizePayMethod(null)).toBe("");
    expect(payMethodLabel("Venmo")).toBe("Venmo");
    expect(payMethodOptions("Venmo").at(-1).value).toBe("Venmo");
    expect(payMethodOptions("check")).toHaveLength(PAY_METHOD_VALUES.length);
    expect(categoryOptions("Pest Control ").length).toBe(10);
    expect(categoryOptions("Roofing").at(-1).value).toBe("Roofing");
  });

  it("picking a vendor fills blanks only", () => {
    const v = { id: "v1", name: "CJ the bug guy", pay_method: "zelle", specialty: "Pest control" };
    expect(applyVendorPick({ payment_method: "", category: "" }, v)).toMatchObject({ maint_vendor_id: "v1", vendor_name: "CJ the bug guy", payment_method: "zelle", category: "Pest control" });
    expect(applyVendorPick({ payment_method: "check", category: "HVAC repair" }, v)).toMatchObject({ payment_method: "check", category: "HVAC repair" });
    expect(applyVendorPick({ maint_vendor_id: "v1" }, null).maint_vendor_id).toBe("");
  });

  it("groups unpaid by vendor with totals", () => {
    const r = groupQueue([
      { vendor: "A", amount: 100.1, paid: false }, { vendor: "A", amount: 50, paid: false },
      { vendor: "B", amount: 200, paid: false, payment_note: "Paid by Zelle" }, { vendor: "B", amount: 999, paid: true },
    ]);
    expect(r.total).toBe(350.1);
    expect(r.count).toBe(3);
    expect(r.groups.map((g) => g.vendor)).toEqual(["B", "A"]);
    expect(r.groups[0].payment_note).toBe("Paid by Zelle");
    expect(r.paid).toHaveLength(1);
  });

  it("mark paid blockers mirror the server", () => {
    const today = "2026-12-30";
    expect(markPaidBlocker({ method: "", payDate: today, today })).toMatch(/Pick how/);
    expect(markPaidBlocker({ method: "zelle", payDate: "2026-12-31", today })).toMatch(/future/);
    expect(markPaidBlocker({ method: "check", payDate: today, reference: " ", today })).toMatch(/check number/);
    expect(markPaidBlocker({ method: "zelle", payDate: today, reference: "", today })).toBeNull();
  });
});

describe("maintenance payout access and safety", () => {
  it("page is in the Payroll group, gated like other payroll pages", () => {
    for (const [role, ok] of [["app_manager", true], ["executive_director", true], ["office_manager", true],
      ["accounting_manager", false], ["compliance_manager", false], ["home_director", false], ["caregiver", false], ["home_overseer", false]]) {
      expect(canAccess(role, "user", "/maintenance-payouts", [], []), role).toBe(ok);
    }
    expect(read("src/AuthenticatedRoutes.jsx")).toMatch(/path="\/maintenance-payouts"/);
    expect(read("src/lib/navConfig.js")).toMatch(/group: "Payroll", label: "Maintenance Payouts"/);
    expect(read("src/pages/MaintenancePayouts.jsx")).toMatch(/<PayrollAccessGuard>/);
  });

  it("every new function revokes PUBLIC/anon and pins search_path", () => {
    const fns = [...MIG.matchAll(/create or replace function public\.(\w+)\(/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThanOrEqual(8);
    for (const f of fns) {
      expect(MIG).toMatch(new RegExp(`revoke [^;]*on function public\\.${f}\\([^;]*from public, anon`));
    }
    const definers = MIG.match(/security definer/g) || [];
    const paths = MIG.match(/set search_path = public, pg_temp/g) || [];
    expect(paths.length).toBeGreaterThanOrEqual(definers.length);
  });

  it("writes no check register, contractor payment or billing table", () => {
    for (const t of ["check_register", "contractor_payment", "accounting_invoice", "accounting_payment", "billing_profile"]) {
      expect(MIG).not.toMatch(new RegExp(`(insert into|update) public\\.${t}\\b`));
    }
    expect(MIG.startsWith("set local lock_timeout") || /^\s*(--[^\n]*\n)*\s*set local lock_timeout = '3s';/.test(MIG)).toBe(true);
  });
});
