// Holds the client and migration 20261128214500 to one contract.
//
// RE-SCOPED 2026-11-28: the migration changes ONLY the two gate functions. Draft PR #1240 owns accounting_payment,
// invoice_line_item, collection_case and collection_effort, and Batch A already closed intercompany_transfer on live.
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
const MIGRATION = "supabase/migrations/20261128214500_placement_agent_no_financial_writes.sql";
const sql = read(MIGRATION);
// the executable statements only: the header is prose and mentions the tables it deliberately does NOT touch
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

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

  it("the migration creates, drops or alters NO policy, table or row-security setting (so it cannot collide with #1240)", () => {
    expect(code).not.toMatch(/create\s+policy/i);
    expect(code).not.toMatch(/drop\s+policy/i);
    expect(code).not.toMatch(/alter\s+table/i);
    expect(code).not.toMatch(/create\s+table/i);
    expect(code).not.toMatch(/\bgrant\b[^;]*\bon\s+(table\s+)?public\.(?!can_)/i);
  });

  it.each([
    "accounting_payment",
    "invoice_line_item",
    "collection_case",
    "collection_effort",
    "intercompany_transfer",
    "billing_audit_log",
  ])("the executable statements never mention %s (owned by #1240 or already closed by Batch A)", (table) => {
    expect(code).not.toContain(table);
  });

  it("it only ever (re)defines the two gate functions", () => {
    const defs = [...code.matchAll(/create or replace function public\.([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(defs).toEqual(["can_read_billing_data", "can_write_billing_data"]);
  });

  it("no other migration in the repository creates a policy of the same name as another open money migration", () => {
    // If #1240's migration is in this checkout, no policy name may be created by both files.
    const dir = path.join(root, "supabase/migrations");
    const money = fs.readdirSync(dir).filter((f) => f.endsWith("_rls_close_money_billing_tables.sql"));
    if (money.length === 0) return;
    const names = (t) => [...t.matchAll(/create policy (\w+)/gi)].map((m) => m[1]);
    const theirs = new Set(names(fs.readFileSync(path.join(dir, money[0]), "utf8")));
    expect(names(code).filter((n) => theirs.has(n))).toEqual([]);
  });

  it("the migration revokes PUBLIC and anon on both predicates", () => {
    expect(sql).toMatch(/revoke all on function public\.can_read_billing_data\(\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.can_write_billing_data\(\) from public, anon/);
  });

  it("the migration header records the transfer / discharge side effect and the decision, and the dry-run script is committed", () => {
    expect(sql).toMatch(/DECIDED 2026-11-28 \(Troy\): placement agents do not transfer or discharge residents/);
    expect(sql).toContain("canTransferOrDischargeResident");
    expect(sql).toContain("SECURITY_REVIEW_BACKLOG.md item 10");
    expect(sql).toContain("transfer_resident");
    expect(sql).toContain("discharge_resident");
    expect(sql).toContain("05_live_dry_run_states_and_rpcs.sql");
    const states = read("supabase/tests/placement_agent_writes/05_live_dry_run_states_and_rpcs.sql");
    expect(states).toMatch(/raise exception E'ZZDRYRUN/);
    expect(states).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?<!0000-0000-0000-00000000000[123])/);
  });

  it("the post-#1240 live dry run is committed, embeds the migration verbatim, and records what a placement agent loses and a Team Lead keeps", () => {
    const f = read("supabase/tests/placement_agent_writes/06_live_dry_run_after_1240.sql");
    expect(f).toContain(sql.trimEnd());
    expect(f).toMatch(/raise exception E'ZZDRYRUN/);
    expect(f).toMatch(/placement_agent \(2\)\s+A\s+t xW WW WW - -W- WWW--\s+B\s+f -- -- -- - --- -----/);
    expect(f).toMatch(/Team Lead keeps invoice lines and audit inserts/);
  });

  it("the live dry run embeds the migration text verbatim", () => {
    const dry = read("supabase/tests/placement_agent_writes/04_live_dry_run.sql");
    expect(dry).toContain(sql.trimEnd());
    expect(dry).toMatch(/raise exception E'ZZDRYRUN/);
  });

  it("the SQL proof is wired into CI and checks both apply orders against #1240", () => {
    expect(read(".github/workflows/verify-migrations.yml")).toContain(
      "scripts/verify-placement-agent-writes-sql.sh",
    );
    const script = read("scripts/verify-placement-agent-writes-sql.sh");
    expect(script).toContain("rls_close_money_billing_tables");
    expect(script).toContain("both orders end in the identical fingerprint");
  });

  it("the fixture keeps a placement agent WITH the accounting department, who still writes via has_finance_access()", () => {
    const fixture = read("supabase/tests/placement_agent_writes/00_fixture.sql");
    expect(fixture).toMatch(/placement_agent WITH accounting department',true,true/);
  });
});
