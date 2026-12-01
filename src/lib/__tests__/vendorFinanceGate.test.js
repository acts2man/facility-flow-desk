// Pins 20261126050200_vendor_finance_gate_commit_live_policy.sql: public.vendor (tax_id_last4, tax_id_encrypted, w9_url,
// ach_account_last4) stays behind has_finance_access(). Behaviour proven in supabase/tests/vendor_finance_gate/01_rollback_dry_run.sql.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const code = (s) => s.replace(/--[^\n]*/g, "");
const migration = code(read("supabase/migrations/20261126050200_vendor_finance_gate_commit_live_policy.sql"));

describe("vendor finance gate (committed copy of the live policy)", () => {
  it("keeps row security on and creates exactly the finance-only policy, only when absent", () => {
    expect(migration).toMatch(/alter table public\.vendor enable row level security;/);
    expect(migration).toMatch(/if not exists \(\s*select 1 from pg_policies[\s\S]*policyname = 'vendor_finance_only'/);
    expect(migration).toMatch(/create policy vendor_finance_only on public\.vendor\s+for all to authenticated\s+using \(public\.has_finance_access\(\)\)\s+with check \(public\.has_finance_access\(\)\);/);
  });
  it("never opens the table: no drop policy, no grant, no using (true)", () => {
    expect(migration).not.toMatch(/drop policy/i);
    expect(migration).not.toMatch(/\bgrant\b/i);
    expect(migration).not.toMatch(/using\s*\(\s*true\s*\)/i);
  });
});
