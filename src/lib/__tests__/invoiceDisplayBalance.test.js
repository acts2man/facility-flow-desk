import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { invoiceDisplayBalance } from "@/lib/invoiceDisplayBalance";

describe("invoiceDisplayBalance", () => {
  it("an applied credit memo shows $0 and 'Fully applied', never its negative amount", () => {
    expect(invoiceDisplayBalance({ invoice_type: "credit_memo", status: "credit_memo", balance: -3.2, applied_to_invoice_id: "x" }))
      .toEqual({ balance: 0, label: "Fully applied" });
  });
  it("an unapplied credit memo says how much credit is left", () => {
    expect(invoiceDisplayBalance({ invoice_type: "credit_memo", balance: "-415.30" }).label).toBe("Unapplied credit $415.30");
  });
  it("a normal invoice shows its stored balance", () => {
    expect(invoiceDisplayBalance({ invoice_type: "standard", balance: 155.6 })).toEqual({ balance: 155.6, label: null });
  });
});

describe("discharge billing review survives the discharge", () => {
  it("resolve_alert_tasks skips discharge_billing_review", () => {
    const sql = fs.readFileSync("supabase/migrations/20261216224500_discharge_review_survives_discharge.sql", "utf8");
    expect(sql).toMatch(/t\.task_type is distinct from 'discharge_billing_review'/);
    expect(sql).toMatch(/t\.task_type is distinct from 'recurring_task'/);
    expect(sql).toMatch(/t\.task_type is distinct from 'walkthrough_item'/);
  });
  it("the bookkeeping cleanup is guarded by id and current value", () => {
    const sql = fs.readFileSync("supabase/migrations/20261216225500_remove_bookkeeping_inbox_from_billing_profiles.sql", "utf8");
    const updates = sql.split(/;\s*\n/).filter(s => /^\s*update/m.test(s));
    expect(updates).toHaveLength(2);
    for (const u of updates) {
      expect(u).toMatch(/where id/);
      expect(u).toMatch(/= 'bookkeeping\.department02@gmail\.com'/);
    }
  });
});
