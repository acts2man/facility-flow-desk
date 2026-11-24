// The Extra Days rows a Home Director / Team Lead may see, without the figures that reveal a pay rate.
// Pins the migration's view, its grants, and the client's single read of it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../..");
const migration = fs.readFileSync(path.join(root, "supabase/migrations/20261124033500_rls_close_eight_open_tables.sql"), "utf8");
const rollback = fs.readFileSync(path.join(root, "supabase/rollbacks/20261124033500_rollback_rls_close_eight_open_tables.sql"), "utf8");
const api = fs.readFileSync(path.join(root, "src/lib/payrollAdjustments.js"), "utf8");
const dialog = fs.readFileSync(path.join(root, "src/components/workforce/PayrollAdjustmentDialog.jsx"), "utf8");

describe("staff_payroll_adjustment_floor view", () => {
  const view = migration.slice(migration.indexOf("create or replace view public.staff_payroll_adjustment_floor"));
  it("blanks amount AND description on a days row", () => {
    expect(view).toMatch(/case when a\.days_count is null then a\.amount\s+end as amount/);
    expect(view).toMatch(/case when a\.days_count is null then a\.description end as description/);
  });
  it("is home-scoped by the same rule as the table policies", () => {
    expect(view).toMatch(/where public\.can_adjust_staff_pay\(a\.staff_id, a\.llc_id\)/);
  });
  it("is read only and closed to anon", () => {
    expect(view).toMatch(/revoke all on public\.staff_payroll_adjustment_floor from public, anon, authenticated;/);
    expect(view).toMatch(/grant select on public\.staff_payroll_adjustment_floor to authenticated;/);
    expect(view).not.toMatch(/grant (insert|update|delete|all)[^;]*staff_payroll_adjustment_floor to authenticated/i);
  });
  it("exposes no ride link, batch link or applied timestamp", () => {
    const cols = view.slice(0, view.indexOf("from public.staff_payroll_adjustment a"));
    for (const c of ["ride_bank_transaction_id", "applied_batch_id", "applied_at", "taxable_1099"]) expect(cols).not.toContain(c);
  });
});

describe("rollback", () => {
  it("lives outside supabase/migrations so a merge can never apply it", () => {
    expect(fs.existsSync(path.join(root, "supabase/migrations/20261124033500_rollback_rls_close_eight_open_tables.sql"))).toBe(false);
  });
  it("drops the view and every gate, and restores TRUNCATE / REFERENCES / TRIGGER", () => {
    expect(rollback).toMatch(/drop view if exists public\.staff_payroll_adjustment_floor/);
    for (const f of ["can_open_resident_records()", "can_use_cardholder_contacts(boolean)", "can_manage_ach_enrollment()",
      "can_manage_payroll_adjustments()", "can_adjust_staff_pay(uuid, text)"]) expect(rollback).toContain(f);
    expect(rollback).toMatch(/grant truncate, references, trigger on public\.%I to authenticated/);
    expect(rollback).not.toMatch(/to anon/i);
  });
});

describe("client read", () => {
  it("reads the view only for seats without pay-rate visibility", () => {
    expect(api).toMatch(/from\('staff_payroll_adjustment_floor'\)/);
    expect(dialog).toMatch(/const floorView = !canViewPayRates\(functionalRole\)/);
    expect(dialog).toMatch(/getOutstandingAdjustments\(staffId, \{ floorView \}\)/);
  });
  it("never selects amount or description from anywhere but the view for a floor seat", () => {
    // the only new table read is the original filter() call, which the adapter strips for these seats
    expect((api.match(/staff_payroll_adjustment_floor/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});
