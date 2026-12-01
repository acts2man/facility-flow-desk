// `suggest_billing_rate` had no authorization check of its own. This pins the gate that was added, the predicate it
// uses, and - just as importantly - the limit of what the gate actually closes.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261123014500_suggest_billing_rate_finance_gate.sql"), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("suggest_billing_rate is gated server-side", () => {
  it("refuses before it reads anything", () => {
    const fn = STMTS.slice(STMTS.indexOf("function public.suggest_billing_rate"));
    const gate = fn.indexOf("can_suggest_billing_rate()");
    const firstRead = fn.indexOf("select array_agg(id) into v_ids");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(firstRead);
    expect(fn).toMatch(/errcode = '42501'/);
  });

  it("builds on the established finance predicate rather than reimplementing it", () => {
    const pred = STMTS.slice(STMTS.indexOf("function public.can_suggest_billing_rate"),
                             STMTS.indexOf("revoke all on function public.can_suggest_billing_rate"));
    expect(pred).toMatch(/public\.has_finance_access\(\)/);
    // the arms of has_finance_access are NOT copied in
    expect(pred).not.toMatch(/finance_access_grant/);
    expect(pred).not.toMatch(/'accounting'/);
  });

  it("also admits the seat that runs the only workflow which calls it", () => {
    const pred = STMTS.slice(STMTS.indexOf("function public.can_suggest_billing_rate"),
                             STMTS.indexOf("revoke all on function public.can_suggest_billing_rate"));
    // exactly the test reactivate_resident itself applies
    expect(pred).toMatch(/up\.is_admin = true/);
    expect(pred).toMatch(/up\.role in \('admin', 'app_manager'\)/);
    expect(pred).toMatch(/up\.department in \('admin', 'resident_services'\)/);
    expect(pred).toMatch(/up\.is_active = true/);
  });

  it("takes no role or user id from the caller", () => {
    expect(STMTS).toMatch(/can_suggest_billing_rate\(\) returns boolean/);
    expect(STMTS).toMatch(/suggest_billing_rate\(p_resident_id uuid, p_payer_alias_id uuid\)/);
    expect(STMTS).toMatch(/auth\.uid\(\)/);
    // no argument that a browser could use to claim authority
    expect(STMTS).not.toMatch(/p_(role|user_id|actor|caller|is_admin)\b/);
  });

  it("keeps anon out of both functions", () => {
    for (const fn of ["can_suggest_billing_rate\\(\\)", "suggest_billing_rate\\(uuid, uuid\\)"]) {
      expect(STMTS).toMatch(new RegExp(`revoke all on function public\\.${fn} from public, anon`));
      expect(STMTS).toMatch(new RegExp(`grant execute on function public\\.${fn} to authenticated, service_role`));
    }
    const grantsToAnon = STMTS.match(/\bgrant\b[^;]*\banon\b[^;]*;/gi) || [];
    expect(grantsToAnon).toEqual([]);
  });

  it("changes the function's body by the gate alone", () => {
    // every original return and both reads are still there, with live's own wording
    expect(STMTS).toContain("'source', 'No prior billing profile for this payer.'");
    expect(STMTS).toContain("'source', 'No full-month invoice history found. Enter the rate manually.'");
    expect(STMTS).toContain("'full_month_invoices_found', v_n");
    expect(STMTS).toMatch(/from accounting_invoice/);
    expect(STMTS).toMatch(/from billing_profile/);
  });

  it("does not pretend to close the underlying exposure", () => {
    // billing_profile / accounting_invoice / payer_alias each carry one policy whose predicate is literally true, so
    // a signed-in login can still read the same figures from the tables. Saying so in the migration is the point.
    expect(MIG).toMatch(/authenticated_all/);
    expect(MIG).toMatch(/literally `true`/);
    expect(MIG).toMatch(/SECURITY_REVIEW_BACKLOG/);
    // and it does not try to change that RLS here
    expect(STMTS).not.toMatch(/create policy|drop policy|alter table[^;]*enable row level security/i);
  });

  it("touches nothing but those two functions", () => {
    const creates = STMTS.match(/create (or replace )?(function|table|policy|trigger|index)[^\n(]*/gi) || [];
    expect(creates).toHaveLength(2);
    for (const t of ["resident", "lead", "billing_profile", "accounting_invoice", "check_register",
                     "contractor_payment", "user_profile"]) {
      expect(STMTS).not.toMatch(new RegExp(`(insert into|update|delete from)\\s+(public\\.)?${t}\\b`, "i"));
    }
  });

  it("its only client caller is the reactivation wizard, which needs the prefill", () => {
    const dialog = fs.readFileSync(
      path.join(ROOT, "src/components/residents/ReactivateResidentDialog.jsx"), "utf8");
    expect(dialog).toContain('supabase.rpc("suggest_billing_rate"');
    // and nothing else in the app calls it
    const callers = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__") walk(f); }
        else if (/\.(jsx?|tsx?)$/.test(e.name) && fs.readFileSync(f, "utf8").includes('rpc("suggest_billing_rate"')) {
          callers.push(path.relative(ROOT, f));
        }
      }
    };
    walk(path.join(ROOT, "src"));
    expect(callers).toEqual(["src/components/residents/ReactivateResidentDialog.jsx"]);
  });
});
