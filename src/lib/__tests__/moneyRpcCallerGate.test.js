// Pins migration 20261212180000_money_rpc_caller_gate.sql (security audit 2026-12-12, finding B1).
// The behavioural proof is `bash scripts/verify-money-rpc-gate-sql.sh` (throwaway PostgreSQL, real roles); these tests keep the
// repository honest about the two things a SQL run cannot see: who calls each function, and what the files say.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const MIGRATION = read("supabase/migrations/20261212180000_money_rpc_caller_gate.sql");
const ROLLBACK = read("supabase/rollbacks/20261212180000_rollback_money_rpc_caller_gate.sql");

const MONEY = ["edit_payment_amount", "unreconcile_deposit", "reconcile_deposit_to_payment", "reconcile_deposit_to_payments", "match_mastercare_remittance", "run_collections_automation"];
const WRITE = ["claim_invoice_number"]; // two overloads
const SERVER_ONLY = [
  "apply_cash_allocation", "apply_cash_allocation_pni", "cascade_payment_to_oldest", "anchor_usage_based_next_invoice_date",
  "reconcile_billing_dates", "reconcile_billing_gaps", "resolve_promises_to_pay", "build_collections_worklist",
  "stage_mastercare_weekly_report", "record_portal_payment",
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist", "__tests__", "tests"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("money RPC caller gate: migration text", () => {
  it("wraps every client-called function and asks the gate before the original runs", () => {
    for (const name of [...MONEY, ...WRITE]) {
      expect(MIGRATION, name).toMatch(new RegExp(`alter function public\\.${name}\\(`));
      expect(MIGRATION, name).toMatch(new RegExp(`rename to ${name}__impl`));
    }
    // 8 wrappers: 7 names, claim_invoice_number twice
    expect(MIGRATION.match(/^security definer$/gm)?.length).toBe(8);
    expect(MIGRATION.match(/if not public\.money_rpc_caller_ok\('(money|write)'\) then/g)?.length).toBe(8);
    for (const name of MONEY) expect(MIGRATION).toMatch(new RegExp(`money_rpc_caller_ok\\('money'\\)[\\s\\S]{0,260}${name}__impl`));
    expect(MIGRATION).toMatch(/money_rpc_caller_ok\('write'\)[\s\S]{0,200}claim_invoice_number__impl\(p_llc_id, p_year\)/);
    expect(MIGRATION).toMatch(/money_rpc_caller_ok\('write'\)[\s\S]{0,300}claim_invoice_number__impl\(p_facility_id/);
  });

  it("raises 42501 and never edits a function body (no create or replace of an original)", () => {
    expect(MIGRATION.match(/using errcode = '42501'/g)?.length).toBe(8);
    expect(MIGRATION).not.toMatch(/create or replace function public\.(edit_payment_amount|unreconcile_deposit|claim_invoice_number)/);
  });

  it("revokes every server-only function from anon and authenticated, and leaves service_role alone", () => {
    for (const name of SERVER_ONLY) {
      expect(MIGRATION, name).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`));
    }
    expect(MIGRATION).not.toMatch(/revoke all on function public\.(apply_cash_allocation|record_portal_payment)\([^)]*\) from[^;]*service_role/);
  });

  it("locks every renamed original from every client role and from service_role", () => {
    expect(MIGRATION.match(/__impl\([^)]*\)\s*(\n\s*)?from public, anon, authenticated, service_role;/g)?.length).toBe(8);
  });

  it("passes the no-user case only for service_role or a postgres / supabase_admin session", () => {
    expect(MIGRATION).toMatch(/when auth\.uid\(\) is not null then/);
    expect(MIGRATION).toMatch(/coalesce\(auth\.role\(\), ''\) = 'service_role'\s+or session_user in \('postgres', 'supabase_admin'\)/);
    expect(MIGRATION).toMatch(/revoke all on function public\.money_rpc_caller_ok\(text\) from public, anon, authenticated;/);
  });

  it("every SECURITY DEFINER wrapper revokes PUBLIC and anon (the lint-definer-grants rule)", () => {
    const defs = [...MIGRATION.matchAll(/create function public\.(\w+)\(([\s\S]*?)\)\s*returns[\s\S]*?security definer/g)];
    expect(defs.length).toBe(8);
    for (const [, name] of defs) {
      expect(MIGRATION, name).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon;`));
    }
  });

  it("aborts the transaction unless the end state is the described one", () => {
    expect(MIGRATION).toMatch(/expected 8 locked __impl functions/);
    expect(MIGRATION).toMatch(/server-only function % is still executable by a client role/);
  });

  it("stamps later than the newest migration this was written against", () => {
    expect("20261212180000" > "20261212153500").toBe(true);
  });
});

describe("money RPC caller gate: nobody calls a server-only function from a browser", () => {
  const files = [...walk(path.join(ROOT, "src")), ...walk(path.join(ROOT, "supabase/functions")), ...walk(path.join(ROOT, "scripts"))];
  for (const name of SERVER_ONLY) {
    it(`${name}: only server code (edge functions with the service key) references it`, () => {
      const hits = files.filter((f) => new RegExp(`(rpc\\(\\s*|rpc:\\s*|\\.rpc\\(\\s*)['"\`]${name}['"\`]`).test(fs.readFileSync(f, "utf8")));
      const inSrc = hits.filter((f) => f.startsWith(path.join(ROOT, "src")));
      expect(inSrc, `browser code now calls ${name}; the revoke would break it`).toEqual([]);
      for (const f of hits) {
        // the only permitted server callers are the two edge functions that build their client from the service key
        expect(f).toMatch(/supabase\/functions\/(pay-portal|stripe-webhook)\//);
        expect(fs.readFileSync(f, "utf8")).toMatch(/createClient\(\s*supabaseUrl,\s*serviceKey\s*\)/);
      }
    });
  }
});

describe("money RPC caller gate: rollback", () => {
  it("renames every original back, drops every wrapper and the helper, and re-grants the server-only functions", () => {
    for (const name of [...MONEY, ...WRITE]) {
      expect(ROLLBACK, name).toMatch(new RegExp(`alter function public\\.${name}__impl\\(`));
    }
    expect(ROLLBACK.match(/rename to /g)?.length).toBe(8);
    expect(ROLLBACK.match(/drop function if exists public\./g)?.length).toBe(9); // 8 wrappers + helper
    for (const name of SERVER_ONLY) expect(ROLLBACK, name).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated;`));
  });

  it("is not a deployable migration", () => {
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations/20261212180000_rollback_money_rpc_caller_gate.sql"))).toBe(false);
  });
});
