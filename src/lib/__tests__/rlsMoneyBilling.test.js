// RLS money / billing lane, batch 2 (migration 20261128010000): ten billing tables that carried one policy letting ANY signed-in login read AND
// write. Pins the migration's safety properties, that the rollback undoes exactly what it did, that the dry-run files cannot commit, and the
// two facts about CreditMemoDialog the migration header relies on. Reads files only; no database.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SUFFIX = "_rls_close_money_billing_tables.sql";
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(SUFFIX));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", MIG_FILE), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", MIG_FILE.replace(SUFFIX, "_rollback" + SUFFIX)), "utf8");
const RB_STMTS = RB.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const T = (f) => fs.readFileSync(path.join(ROOT, "supabase/tests/rls_money_billing", f), "utf8");
const FP = T("00_fingerprint.sql");
const PART_A = T("01_before_migration.sql");
const PART_B = T("02_after_migration_and_report.sql");
const ASSEMBLE = T("assemble.sh");
const DIALOG = fs.readFileSync(path.join(ROOT, "src/components/billing/CreditMemoDialog.jsx"), "utf8");

const TEN = ["accounting_customer", "accounting_payment", "billing_audit_log", "billing_entity", "billing_flag", "billing_flag_group",
  "collection_case", "collection_effort", "collections_worklist_item", "invoice_line_item"];
const READS_OPEN = ["accounting_payment", "accounting_customer", "billing_entity", "billing_flag", "billing_flag_group", "invoice_line_item", "billing_audit_log"];
const noComments = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("migration identity", () => {
  it("is stamped after the live ledger's newest version when drafted (20261127182000)", () => {
    expect(MIG_FILE.slice(0, 14) > "20261127182000").toBe(true);
  });
  it("has a one-step rollback outside the migrations folder", () => {
    expect(RB).toMatch(/NOT in supabase\/migrations on purpose/);
    expect(RB_STMTS).toMatch(/^begin;/m);
    expect(RB_STMTS).toMatch(/^commit;/m);
  });
  it("says in the file that an independent reviewer is needed, and never opens or closes a transaction itself", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEWER/);
    expect(STMTS).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
  });
  it("names all ten tables", () => {
    for (const t of TEN) expect(MIG).toContain(t);
  });
});

describe("no table keeps an 'any signed-in login' write policy", () => {
  it("drops every old open policy (authenticated_all x8, billing_audit_log_authenticated_all) and never creates one", () => {
    for (const t of ["collection_case", "collection_effort", "invoice_line_item"]) {
      expect(STMTS).toContain(`drop policy if exists authenticated_all on public.${t};`);
    }
    // the other five go through one loop; pin its table list
    const loop = STMTS.slice(STMTS.indexOf("$reads_open_writes_finance$"), STMTS.indexOf("end $reads_open_writes_finance$"));
    const listed = [...loop.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).filter((n) => TEN.includes(n));
    expect(listed.sort()).toEqual(["accounting_customer", "accounting_payment", "billing_entity", "billing_flag", "billing_flag_group"]);
    expect(loop).toContain("drop policy if exists authenticated_all on public.%I");
    expect(STMTS).toContain("drop policy if exists billing_audit_log_authenticated_all on public.billing_audit_log;");
    expect(STMTS).not.toMatch(/create policy authenticated_all/);
    expect(STMTS).not.toMatch(/disable row level security/i);
    expect(STMTS).not.toMatch(/^\s*(grant|truncate)\b/im); // statements only; the self-check's strings mention 'truncate'
  });
  it("every non-SELECT policy is limited to one of the existing gates, and `true` appears only on SELECT policies of the seven open-read tables", () => {
    // the loop's `execute format('create policy ...')` lines are matched too (each ends in `);`)
    const all = STMTS.match(/create policy[\s\S]*?;/g) || [];
    expect(all.length).toBeGreaterThan(10);
    for (const c of all) {
      const isSelect = /for select/.test(c);
      if (isSelect) continue;
      expect(c).not.toMatch(/using \(true\)|with check \(true\)/);
      expect(c).toMatch(/can_use_billing_money_tables|can_write_billing_data|has_finance_access/);
    }
    const openSelects = all.filter((c) => /for select/.test(c) && /using \(true\)/.test(c));
    // loop (five tables, one statement) + invoice_line_item + billing_audit_log
    expect(openSelects.length).toBe(3);
    for (const t of ["collection_case", "collection_effort"]) {
      expect(STMTS).not.toMatch(new RegExp(`create policy ${t}_select[\\s\\S]{0,120}using \\(true\\)`));
    }
    expect(READS_OPEN.length).toBe(7);
  });
  it("reuses the existing gates and never redefines or alters a function", () => {
    expect(STMTS).not.toMatch(/create (or replace )?function|alter function|drop function/i);
    expect(STMTS).toContain("public.can_use_billing_money_tables()");
    expect(STMTS).toContain("public.can_write_billing_data()");
  });
});

describe("collections_worklist_item keeps its own gate", () => {
  it("leaves cwi_read alone and gives cwi_write the same predicate in USING and WITH CHECK", () => {
    expect(STMTS).not.toMatch(/drop policy[^;]*cwi_read/);
    const w = STMTS.slice(STMTS.indexOf("create policy cwi_write"), STMTS.indexOf("revoke references, trigger on public.collections_worklist_item"));
    const pred = "public.has_finance_access() or public._has_functional_role(array['executive_director'::text, 'app_manager'::text, 'accounting_manager'::text])";
    expect(w.split(pred).length - 1).toBe(2);
    expect(w).not.toMatch(/with check \(true\)/);
  });
  it("takes REFERENCES and TRIGGER from authenticated, and UPDATE from authenticated on billing_audit_log only", () => {
    expect(STMTS).toContain("revoke references, trigger on public.collections_worklist_item from authenticated;");
    expect(STMTS).toContain("revoke update on public.billing_audit_log from authenticated;");
  });
});

describe("the rollback undoes exactly what the migration did", () => {
  it("restores authenticated_all on the eight tables, billing_audit_log's own policy, cwi_write's WITH CHECK (true), and the three privileges", () => {
    for (const t of ["accounting_customer", "accounting_payment", "billing_entity", "billing_flag", "billing_flag_group", "collection_case", "collection_effort", "invoice_line_item"]) {
      expect(RB_STMTS).toContain(`'${t}'`);
    }
    expect(RB_STMTS).toContain("create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)");
    expect(RB_STMTS).toContain("create policy billing_audit_log_authenticated_all on public.billing_audit_log for all to authenticated using (true) with check (true);");
    expect(RB_STMTS).toContain("grant update on public.billing_audit_log to authenticated;");
    expect(RB_STMTS).toContain("grant references, trigger on public.collections_worklist_item to authenticated;");
    expect(RB_STMTS).toMatch(/create policy cwi_write[\s\S]*with check \(true\)/);
  });
});

describe("the live dry run cannot commit, and its files agree", () => {
  it("parts A and B and the assembler contain no COMMIT / ROLLBACK statement; part B ends in an unconditional RAISE EXCEPTION", () => {
    for (const f of [PART_A, PART_B, ASSEMBLE]) expect(noComments(f)).not.toMatch(/^(commit|rollback|end)\s*;/im);
    const tail = noComments(PART_B).trim().split("\n").slice(-3).join("\n");
    expect(tail).toMatch(/raise exception E'DRY RUN REPORT/);
    expect(noComments(ASSEMBLE)).toMatch(/printf 'begin;\\n'/);
  });
  it("the fingerprint is one read-only select over the same ten tables", () => {
    const body = noComments(FP);
    expect(body).not.toMatch(/\b(insert|update|delete|create|alter|drop|grant|revoke|truncate)\b/i);
    for (const t of TEN) expect(body).toContain(`'${t}'`);
    for (const t of TEN) expect(PART_A).toContain(`'${t}'`);
  });
  it("every real login is probed on every table and operation, before and after", () => {
    expect(PART_A).toMatch(/run_matrix\('before'\)/);
    expect(PART_B).toMatch(/run_matrix\('after'\)/);
    for (const op of ["select", "insert", "update", "delete"]) expect(PART_A).toContain(`'${op}'`);
    expect(PART_A).toMatch(/key like 'REAL%'/);
    expect(PART_A).toContain("credit_memo_probe('BEFORE migration')");
    expect(PART_B).toContain("credit_memo_probe('AFTER migration')");
  });
});

describe("the two facts the migration header relies on about CreditMemoDialog", () => {
  const writeOff = DIALOG.slice(DIALOG.indexOf("if (isWriteOff) {"), DIALOG.indexOf("} else {", DIALOG.indexOf("if (isWriteOff) {")));
  const standard = DIALOG.slice(DIALOG.indexOf("// Standard credit memo"), DIALOG.indexOf("onSuccess:"));
  it("the collection-case lookup (filter on resident_id AND invoice_id) is in the write-off branch, after the source-invoice update and before the audit row", () => {
    expect(writeOff).toContain("CollectionCase.filter({ resident_id: residentId, invoice_id: invoice.id })");
    const i = (s) => writeOff.indexOf(s);
    expect(i("AccountingInvoice.update(invoice.id")).toBeGreaterThan(-1);
    expect(i("AccountingInvoice.update(invoice.id")).toBeLessThan(i("CollectionCase.filter"));
    expect(i("CollectionCase.filter")).toBeLessThan(i("logBillingAudit"));
  });
  it("the standard credit memo never touches collection cases", () => {
    expect(standard.length).toBeGreaterThan(200);
    expect(standard).not.toMatch(/CollectionCase/);
  });
  it("the migration header says so", () => {
    expect(MIG).toMatch(/WRITE-OFF branch/);
    expect(MIG).toMatch(/NO invoice_id column/);
    expect(MIG).toMatch(/that was wrong/);
  });
});
