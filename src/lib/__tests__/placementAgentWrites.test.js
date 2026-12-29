// Holds the client and migration 20261128024500 to one contract.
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
import {
  BILLING_WRITE_ROLES,
  BILLING_TAB_HIDDEN_ROLES,
  ROLE_NAV_ACCESS,
  ROLE_PERMISSIONS,
  canAccess,
  canSeeResidentBillingTab,
  canWriteBillingData,
} from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261128024500_placement_agent_no_financial_writes.sql";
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
  it("the 2026-11-28 write predicate did NOT list placement_agent (re-added 2026-12-28, see below)", () => {
    expect(fnBody("can_write_billing_data")).not.toContain("placement_agent");
  });

  it("the read predicate DOES still list placement_agent, so the pipeline board keeps billing status", () => {
    expect(fnBody("can_read_billing_data")).toContain("placement_agent");
  });

  it("the read predicate no longer delegates to the write predicate", () => {
    expect(fnBody("can_read_billing_data")).not.toContain("can_write_billing_data");
  });

  it("the client write list matches the NEWEST SQL write predicate exactly (owner 2026-12-28: placement_agent back in)", () => {
    const newest = read("supabase/migrations/20261229004000_placement_agent_convert_and_activate.sql");
    const start = newest.indexOf("create or replace function public.can_write_billing_data");
    const body = newest.slice(start, newest.indexOf("$fn$;", start));
    const inSql = [...body.matchAll(/'([a-z_]+)'/g)]
      .map((m) => m[1])
      .filter((r) => r !== "admin" && r !== "accounting" && r !== "public");
    expect([...inSql].sort()).toEqual([...BILLING_WRITE_ROLES].sort());
    expect(BILLING_WRITE_ROLES).toContain("placement_agent");
  });

  it("canWriteBillingData refuses every non-finance seat", () => {
    for (const seat of [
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

  it("the Billing tab on a resident is gated on canSeeResidentBillingTab, NOT on the write-role list", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    expect(src).toContain("canSeeResidentBillingTab");
    // the write list would also hide the tab from seats that see it today (see the matrix below)
    expect(src).not.toContain("canWriteBillingData");
    expect(src).not.toContain("BILLING_WRITE_ROLES");
    expect(src).toMatch(/\{canSeeBilling && <TabsTrigger value="billing">/);
    expect(src).toMatch(/\{canSeeBilling && \(\s*<TabsContent value="billing">/);
  });

  it("the gate reads the ACTUAL primary role and nothing else (no additional roles, no tab grants)", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    expect(src).toMatch(/canSeeResidentBillingTab\(actualFunctionalRole\)/);
  });

  it("a deep link to ?tab=billing cannot land a gated seat on a hidden tab", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    // the initializer and the ?tab sync effect both guard it
    expect(src).toMatch(/requested === "billing" && !canSeeBilling/);
    expect(src).toMatch(/tabParam === "billing" && !canSeeBilling/);
  });

  it("the hold-history banner opens the Hold History tab (its own tab since 2026-12-16), never the gated billing tab", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    const i = src.indexOf("onViewHistory");
    expect(src.slice(i, i + 80)).toContain('setActiveTab("holds")');
    expect(src.slice(i, i + 80)).not.toContain("billing");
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

// ── The Billing tab on /residents/:id: hidden for primary role placement_agent, and for nobody else ──────────────────
// Review of 8bf5c4e found the first version keyed the tab on the write-role list, which also hid it from seats that see
// it today. This matrix is the guard: every role the app knows about, plus the shapes AuthContext can hand over.
const KNOWN_ROLES = [
  ...new Set([
    ...Object.keys(ROLE_NAV_ACCESS),
    ...Object.keys(ROLE_PERMISSIONS),
    "app_manager", "executive_director", "office_manager", "compliance_manager", "it_department",
    "accounting_manager", "resident_services_coordinator", "placement_agent", "home_director", "home_admin",
    "caregiver", "care_home_director", "care_home_admin", "care_home_staff",
  ]),
];

describe("Billing tab on a resident: hidden for primary role placement_agent ONLY", () => {
  it("evaluates a real matrix (not a vacuous one)", () => {
    expect(KNOWN_ROLES.length).toBeGreaterThanOrEqual(12);
    for (const r of ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator", "compliance_manager", "home_director", "caregiver", "it_department", "placement_agent"]) {
      expect(KNOWN_ROLES).toContain(r);
    }
  });

  it("is hidden for placement_agent and home_overseer, and for NO other known role", () => {
    // home_overseer (Administrator Overseer, My Homes portal) is hidden by its own rule, BILLING_TAB_HIDDEN_FOR_OVERSEER,
    // so the placement-agent list below stays exactly as the owner decided. Adding a role here is a deliberate edit.
    expect(KNOWN_ROLES.filter((r) => !canSeeResidentBillingTab(r)).sort()).toEqual(["home_overseer", "placement_agent"]);
  });

  it("the hidden list is exactly placement_agent (a second role cannot be added silently)", () => {
    expect([...BILLING_TAB_HIDDEN_ROLES]).toEqual(["placement_agent"]);
  });

  it("is shown for every shape that carries no primary role: a platform admin with no functional role keeps the tab", () => {
    for (const r of [null, undefined, "", "some_future_role"]) expect(canSeeResidentBillingTab(r)).toBe(true);
    // that seat really does reach the page today
    expect(canAccess(null, "admin", "/residents/:id")).toBe(true);
  });

  it("the roles outside BILLING_WRITE_ROLES that reach the page keep the tab (the exact case the write-role list got wrong)", () => {
    const outsideWriteList = KNOWN_ROLES.filter((r) => !canWriteBillingData(r) && r !== "placement_agent" && r !== "home_overseer");
    expect(outsideWriteList.length).toBeGreaterThan(0);
    for (const r of outsideWriteList) expect(canSeeResidentBillingTab(r)).toBe(true);
  });

  it("someone who reaches the page through an ADDITIONAL ROLE keeps the tab", () => {
    // home_director has no /residents/:id of its own; an additional finance role opens it
    expect(canAccess("home_director", "user", "/residents/:id")).toBe(false);
    expect(canAccess("home_director", "user", "/residents/:id", ["accounting_manager"])).toBe(true);
    expect(canSeeResidentBillingTab("home_director")).toBe(true);
  });

  it("someone who reaches the page through a TAB GRANT keeps the tab", () => {
    expect(canAccess("home_director", "user", "/residents/:id", [], ["Residents"])).toBe(true);
    expect(canSeeResidentBillingTab("home_director")).toBe(true);
    expect(canAccess("it_department", "user", "/residents/:id", [], ["Residents"])).toBe(true);
    expect(canSeeResidentBillingTab("it_department")).toBe(true);
  });

  it("a second or third argument cannot change the answer (additional roles / tab grants are not inputs)", () => {
    expect(canSeeResidentBillingTab.length).toBe(1);
    // .length ignores parameters that have defaults, so pin the declared signature in the source as well
    expect(read("src/lib/permissions.js")).toMatch(/export function canSeeResidentBillingTab\(functionalRole\) \{/);
    expect(canSeeResidentBillingTab("home_director", ["placement_agent"], ["Residents"])).toBe(true);
    // and a primary placement_agent stays hidden even when it carries an additional finance role: the database gate
    // reads the primary assigned_role only, so the screen and the server agree
    expect(canSeeResidentBillingTab("placement_agent", ["accounting_manager"], ["Finance"])).toBe(false);
  });

  it("a primary accounting_manager or office_manager who carries placement_agent as an ADDITIONAL role keeps the tab (two live logins)", () => {
    expect(canSeeResidentBillingTab("accounting_manager", ["resident_services_coordinator", "placement_agent"])).toBe(true);
    expect(canSeeResidentBillingTab("office_manager", ["resident_services_coordinator", "placement_agent", "accounting_manager"])).toBe(true);
  });

  it("placement_agent still reaches /residents/:id (only the tab is hidden, not the page)", () => {
    expect(ROLE_NAV_ACCESS.placement_agent).toContain("/residents/:id");
  });
});
