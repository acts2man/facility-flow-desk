// RLS ops lane PR 1 ("safe now"): 13 money tables closed to the finance seats, writes locked on llc / expense_category,
// five small tables closed, and the Team Lead taken out of the shared money gate. Pins the migration's safety properties,
// that the rollback and the proofs list the same tables, and that the SQL role lists match the app.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canManageExpenseCategories } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith("_rls_ops_safe_now.sql"));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", MIG_FILE), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const RB = fs.readFileSync(
  path.join(ROOT, "supabase/rollbacks", MIG_FILE.replace("_rls_ops_safe_now", "_rollback_rls_ops_safe_now")), "utf8");
const AFTER = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_ops_safe_now/02_after.sql"), "utf8");
const LIVE = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_ops_safe_now/02_live_rollback_test.sql"), "utf8");

const MONEY = ["bank_account", "bank_transaction", "bank_payment_match", "bank_statement_balance", "transaction_allocation",
  "payment_allocation", "cash_allocation_rule", "disbursement_batch", "disbursement_entry", "vendor_rule",
  "intercompany_reason", "invoice_sequence", "budget_alert"];

const fnBody = (name) => {
  const start = STMTS.indexOf(`create or replace function public.${name}`);
  expect(start).toBeGreaterThan(-1);
  return STMTS.slice(start, STMTS.indexOf("$fn$;", start + 20));
};

describe("migration identity", () => {
  it("is stamped after the live ledger newest version (20261126015000 when restamped)", () => {
    const v = MIG_FILE.slice(0, 14);
    expect(v > "20261126015000").toBe(true);
  });
  it("has a one-step rollback OUTSIDE the migrations folder with the same version", () => {
    expect(RB).toMatch(/NOT in supabase\/migrations on purpose/);
    expect(RB).toMatch(/begin;/);
    expect(RB).toMatch(/commit;/);
  });
});

describe("the 13 money tables", () => {
  it("drop the open policy and get one policy per command, all on the finance gate", () => {
    for (const t of MONEY) {
      const old = t === "budget_alert" ? "budget_alert_authenticated_all" : "authenticated_all";
      expect(STMTS).toContain(`drop policy if exists ${old} on public.${t};`);
      for (const cmd of ["select", "insert", "update", "delete"]) {
        expect(STMTS).toMatch(new RegExp(`create policy ${t}_${cmd}_finance_seat on public\\.${t} for ${cmd} to authenticated`));
      }
    }
    expect((STMTS.match(/can_use_billing_money_tables\(\)/g) ?? []).length).toBeGreaterThanOrEqual(13 * 5);
  });
  it("the rollback puts the open policy back on every one and the proof covers every one", () => {
    for (const t of MONEY) {
      expect(RB).toContain(`on public.${t} for all to authenticated using (true) with check (true);`);
      expect(AFTER).toContain(`'${t}'`);
      expect(LIVE).toContain(`'${t}'`);
    }
  });
});

describe("gap 1: the Team Lead is out of the shared money gate", () => {
  it("compliance_manager is no longer in the primary-role list; the other roles and arms are unchanged", () => {
    const body = fnBody("can_use_billing_money_tables").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(body).not.toContain("'compliance_manager'");
    expect(body).toContain("in ('app_manager','executive_director','office_manager')");
    expect(body).toContain("in ('accounting_manager','resident_services_coordinator')");
    expect(body).toContain("?| array['accounting_manager','resident_services_coordinator']");
    expect(body).toContain("tok = 'Finance' or tok like 'Bank Activity%'");
    expect(body).toContain("fa.assigned_role is null and up.role = 'admin'");
    expect(body).toContain("public.has_finance_access()");
  });
  it("the rollback puts compliance_manager back", () => {
    expect(RB).toContain("in ('app_manager','executive_director','office_manager','compliance_manager')");
  });
  it("lists every object that shares the function, in the file, so nothing is closed by surprise", () => {
    for (const n of ["can_read_resident_billing_tables", "can_use_bed_lease_payouts", "billing_exception", "intercompany_transfer",
      "mastercare_remittance", "mastercare_report_dispatch", "pni_statement", "pni_transaction", "promise_to_pay", "receipt_pending",
      "bed_lease_payout_"]) {
      expect(MIG).toContain(n);
    }
  });
});

describe("llc and expense_category: reads stay open, writes are gated", () => {
  it("keeps a literal-true SELECT and nothing else literal-true", () => {
    expect(STMTS).toMatch(/create policy llc_select_signed_in on public\.llc for select to authenticated using \(true\);/);
    expect(STMTS).toMatch(/create policy expense_category_select_signed_in on public\.expense_category for select to authenticated using \(true\);/);
    expect((STMTS.match(/using \(true\)/g) ?? []).length).toBe(2);
    expect(STMTS).not.toMatch(/with check \(true\)/);
  });
  it("the expense-category gate is byte-for-byte canManageExpenseCategories()", () => {
    const m = fnBody("can_manage_expense_categories").match(/in \(([^)]*)\)/);
    const sql = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    const js = ["executive_director", "office_manager", "app_manager", "accounting_manager", "resident_services_coordinator",
      "compliance_manager", "placement_agent", "home_director", "caregiver"].filter((r) => canManageExpenseCategories(r)).sort();
    expect(sql).toEqual(js);
  });
  it("the LLC editors are the finance gate plus the System Settings grant (which opens /llc-directory)", () => {
    const body = fnBody("can_edit_llc_records");
    expect(body).toContain("public.can_use_billing_money_tables()");
    expect(body).toContain("tok = 'System Settings'");
    const perms = fs.readFileSync(path.join(ROOT, "src/lib/permissions.js"), "utf8");
    expect(perms).toMatch(/"System Settings": \[[\s\S]*?"\/llc-directory"/);
  });
  it("llc_audit_log is append-only for the editors (update_llc_details is SECURITY INVOKER and writes it as the caller)", () => {
    expect(STMTS).toMatch(/create policy llc_audit_log_select_llc_editor/);
    expect(STMTS).toMatch(/create policy llc_audit_log_insert_llc_editor/);
    expect(STMTS).not.toMatch(/policy llc_audit_log_(update|delete)/);
  });
});

describe("tables closed to service role only, and read-open tables moved to the finance gate", () => {
  it("ai_knowledge and overage_request keep NO policy for a signed-in login", () => {
    expect(STMTS).toContain("drop policy if exists authenticated_all on public.ai_knowledge;");
    expect(STMTS).toContain("drop policy if exists authenticated_all on public.overage_request;");
    expect(STMTS).not.toMatch(/create policy \w+ on public\.(ai_knowledge|overage_request)/);
  });
  it("pni_payment and staff_loan_event reads move to the finance gate", () => {
    expect(STMTS).toMatch(/create policy pni_payment_select_finance_seat on public\.pni_payment for select to authenticated using \(\(select public\.can_use_billing_money_tables\(\)\)\)/);
    expect(STMTS).toMatch(/create policy staff_loan_event_select_finance_seat on public\.staff_loan_event for select/);
  });
});

describe("what the file deliberately does NOT do", () => {
  it("touches no row, no table grant, no cron job and none of the tables left for later", () => {
    expect(STMTS).not.toMatch(/^\s*(insert into|update public|delete from)/im);
    expect(STMTS).not.toMatch(/\brevoke\s+(truncate|references|trigger|select|insert|update|delete)\b/i);
    expect(STMTS).not.toMatch(/cron\./i);
    for (const t of ["bed_lease_facility", "invoice_pending_payment", "partner_facility", "accounting_payment", "collection_case",
      "system_alert", "communication_thread", "communication_message"]) {
      expect(STMTS).not.toMatch(new RegExp(`on public\\.${t}\\b`));
    }
  });
  it("every new gate function revokes PUBLIC and anon", () => {
    for (const f of ["can_use_billing_money_tables()", "can_edit_llc_records()", "can_manage_expense_categories()"]) {
      expect(STMTS).toContain(`revoke all on function public.${f}`);
    }
    expect(STMTS).toMatch(/from public, anon;/);
  });
  it("keeps the already-coded deposit guard working for seats outside the gate (body unchanged)", () => {
    expect(STMTS).toContain("alter function public.guard_payment_not_income_coded() security definer set search_path to 'public';");
    expect(STMTS).not.toMatch(/create or replace function public\.guard_payment_not_income_coded/);
  });
  it("takes PUBLIC and anon off the guard function and leaves authenticated and service_role alone", () => {
    expect(STMTS).toContain("revoke all on function public.guard_payment_not_income_coded() from public, anon;");
    expect(STMTS).not.toMatch(/revoke[^;]*guard_payment_not_income_coded\(\)[^;]*authenticated/);
    expect(STMTS).not.toMatch(/revoke[^;]*guard_payment_not_income_coded\(\)[^;]*service_role/);
    // the revoke comes after the ALTER, and the rollback gives the rights back
    expect(STMTS.indexOf("revoke all on function public.guard_payment_not_income_coded()"))
      .toBeGreaterThan(STMTS.indexOf("alter function public.guard_payment_not_income_coded()"));
    expect(RB).toContain("grant execute on function public.guard_payment_not_income_coded() to public, anon;");
  });
  it("says in the file that an independent reviewer is needed", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEWER/);
  });
});
