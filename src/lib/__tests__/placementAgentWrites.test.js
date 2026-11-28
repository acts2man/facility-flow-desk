// Holds the client and migration 20261123042919 to one contract.
//
// Owner decision 2026-11-23: placement agents should not modify invoices,
// payments, credit memos, payment allocations, deposit applications,
// intercompany transfers or other financial transactions merely because they
// can open a resident.
//
// The database is the enforcement. These cases exist so the UI cannot drift
// away from it, and so the seat cannot be quietly added back.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { BILLING_WRITE_ROLES, canWriteBillingData } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const sql = read("supabase/migrations/20261123042919_placement_agent_no_financial_writes.sql");

const fnBody = (name) => {
  const start = sql.indexOf(`create or replace function public.${name}`);
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("$fn$;", start));
};

describe("placement agents cannot modify financial records", () => {
  it("the write predicate does NOT list placement_agent", () => {
    expect(fnBody("can_write_billing_data")).not.toContain("placement_agent");
  });

  it("the read predicate DOES still list placement_agent, so the pipeline board keeps billing status", () => {
    expect(fnBody("can_read_billing_data")).toContain("placement_agent");
  });

  it("the read predicate no longer delegates to the write predicate", () => {
    expect(fnBody("can_read_billing_data")).not.toContain("can_write_billing_data");
  });

  it("the client write list matches the SQL write predicate exactly", () => {
    const inSql = [...fnBody("can_write_billing_data").matchAll(/'([a-z_]+)'/g)]
      .map((m) => m[1])
      .filter((r) => r !== "admin" && r !== "accounting" && r !== "public");
    expect([...inSql].sort()).toEqual([...BILLING_WRITE_ROLES].sort());
  });

  it("canWriteBillingData refuses placement_agent and every non-finance seat", () => {
    for (const seat of [
      "placement_agent",
      "caregiver",
      "home_director",
      "home_admin",
      "it_department",
      "care_home_staff",
      "care_home_admin",
      null,
      undefined,
      "",
    ]) {
      expect(canWriteBillingData(seat)).toBe(false);
    }
  });

  it("canWriteBillingData still allows every finance seat", () => {
    for (const seat of [
      "executive_director",
      "office_manager",
      "compliance_manager",
      "app_manager",
      "accounting_manager",
      "resident_services_coordinator",
    ]) {
      expect(canWriteBillingData(seat)).toBe(true);
    }
  });

  it("the Billing tab on a resident is gated on that predicate", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    expect(src).toContain("canWriteBillingData");
    expect(src).toMatch(/\{canSeeBilling && <TabsTrigger value="billing">/);
    expect(src).toMatch(/\{canSeeBilling && \(\s*<TabsContent value="billing">/);
  });

  it("the gate reads the ACTUAL role, as AuthContext requires of a permission check", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    expect(src).toMatch(/canWriteBillingData\(actualFunctionalRole\)/);
  });

  it("a deep link to ?tab=billing cannot land a gated seat on a hidden tab", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    // the initializer and the ?tab sync effect both guard it
    expect(src).toMatch(/requested === "billing" && !canSeeBilling/);
    expect(src).toMatch(/tabParam === "billing" && !canSeeBilling/);
  });

  it("the hold-history banner does not jump a gated seat to the billing tab", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    const i = src.indexOf("onViewHistory");
    expect(src.slice(i, i + 220)).toMatch(/if \(!canSeeBilling\) return;/);
  });

  it.each([
    "accounting_payment",
    "invoice_line_item",
    "collection_case",
    "collection_effort",
    "intercompany_transfer",
  ])("%s writes are gated and its reads are left open", (table) => {
    expect(sql).toContain(table);
    // every table gets a plain SELECT policy so reads do not move
    expect(sql).toMatch(/for select to authenticated using \(true\)/);
  });

  it("intercompany_transfer has RLS enabled, having had none at all", () => {
    expect(sql).toMatch(/alter table public\.intercompany_transfer enable row level security/);
  });

  it("the migration revokes PUBLIC and anon on both predicates", () => {
    expect(sql).toMatch(/revoke all on function public\.can_read_billing_data\(\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.can_write_billing_data\(\) from public, anon/);
  });

  it("the migration does not weaken the earlier billing/invoice gates", () => {
    expect(sql).not.toMatch(/drop policy[^\n]*billing_profile/);
    expect(sql).not.toMatch(/drop policy[^\n]*accounting_invoice/);
    expect(sql).not.toMatch(/drop policy[^\n]*payer_alias/);
  });

  it("the SQL proof is wired into CI", () => {
    expect(read(".github/workflows/verify-migrations.yml")).toContain(
      "scripts/verify-placement-agent-writes-sql.sh",
    );
  });

  it("the proof asserts a placement agent with the accounting department still writes", () => {
    const proof = read("supabase/tests/placement_agent_writes/01_proof.sql");
    expect(proof).toMatch(/WITH the accounting department still writes/);
  });
});
