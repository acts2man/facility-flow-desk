import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sql = readFileSync(
  resolve(__dirname, "../../../supabase/migrations/20261217041500_collector_credit_billing_side_payments.sql"),
  "utf8",
);

describe("collector credit for billing-side payments (20261217041500)", () => {
  it("window is 21 days, set in one place", () => {
    expect(sql).toMatch(/collections_credit_window_days\(\)\s+returns int language sql immutable\s+as \$\$ select 21 \$\$/);
  });
  it("never credits MasterCare", () => {
    expect(sql).toContain("coalesce(v_inv.collections_track,'') = 'mastercare'");
  });
  it("a fault cannot stop a payment posting", () => {
    expect(sql).toContain("exception when others then");
    expect(sql).toContain("raise warning 'credit_collector_for_payment failed");
  });
  it("skips cascade rows, resends and earlier payment efforts", () => {
    expect(sql).toContain("new.cascaded_from_payment_id is not null");
    expect(sql).toContain("not in ('payment_received','statement_sent','reminder_resent')");
  });
  it("does not double-count with the queue's own log", () => {
    expect(sql).toContain("Auto-credited from posted payment%");
    expect(sql).toContain("'deduped',true");
  });
  it("locks grants and avoids DROP text", () => {
    expect(sql).toContain("revoke all on function public.credit_collector_for_payment() from public, anon;");
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
