// Pins migration 20261215174500 (invoice period overlap guard) so the guard cannot be removed
// or weakened quietly. Reads the migration text; the behaviour itself is proven by the
// rolled-back batch in supabase/tests/invoice_overlap_guard/.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const sql = fs.readFileSync(path.join(root, "supabase/migrations/20261215174500_invoice_period_overlap_guard.sql"), "utf8");
const fn = (name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  const next = sql.indexOf("create or replace function public.", start + 10);
  return sql.slice(start, next === -1 ? undefined : next);
};

describe("invoice period overlap guard", () => {
  it("the predicate is start <= other_end AND end >= other_start and skips void / soft-deleted / credit memo", () => {
    const body = fn("invoice_period_overlaps");
    expect(body).toContain("p_start <= i.period_end and p_end >= i.period_start");
    expect(body).toContain("not in ('void', 'credit_memo')");
    expect(body).toContain("is distinct from 'credit_memo'");
    expect(body).toContain("coalesce(i.is_soft_deleted, false) = false");
  });

  it.each([
    "generate_transfer_final_invoice",
    "generate_discharge_final_invoice",
    "generate_admission_catchup_for_profile",
    "generate_invoices_for_profile",
  ])("%s calls the shared predicate", (name) => {
    expect(fn(name)).toContain("public.invoice_period_overlap(");
  });

  it("transfer: an overlap skips, alerts, and never voids or credits", () => {
    const body = fn("generate_transfer_final_invoice");
    expect(body).toContain("invoice_overlap_alert_raise(");
    expect(body).toContain("'invoices_overlap_skipped'");
    expect(body).not.toMatch(/update\s+accounting_invoice/i);
    expect(body).not.toMatch(/delete\s+from/i);
    expect(body).not.toMatch(/set\s+status\s*=\s*'void'/i);
  });

  it("usage path: an overlap does not advance next_invoice_date (advance still needs created + covered = real)", () => {
    expect(fn("generate_invoices_for_profile")).toContain("(v_created + v_covered) = v_real");
  });

  it("the transfer delivery state is ONE marked, single-line setting", () => {
    const body = fn("transfer_invoice_delivery_mode");
    expect(body).toContain(">>> THE ONE LINE TO CHANGE");
    expect((body.match(/select '[a-z_]+'::text;/g) || []).length).toBe(1);
    expect(body).toContain("select 'auto_send'::text;");
    expect(fn("generate_transfer_final_invoice")).toContain("v_mode = 'auto_send'");
  });

  it("is SECURITY INVOKER everywhere and the new functions revoke public and anon", () => {
    expect(sql).not.toMatch(/security\s+definer/i);
    for (const f of ["invoice_period_overlaps", "invoice_period_overlap", "transfer_invoice_delivery_mode", "invoice_overlap_alert_raise"]) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon;`));
    }
    expect(sql).toContain("notify pgrst, 'reload schema';");
  });

  it("does not touch cron, send paths, or the exempt generators", () => {
    expect(sql).not.toMatch(/cron\.(schedule|alter_job|unschedule)/i);
    expect(sql).not.toMatch(/create or replace function public\.(generate_loa_invoice|run_recurring_billing|transfer_resident)\(/);
  });
});
