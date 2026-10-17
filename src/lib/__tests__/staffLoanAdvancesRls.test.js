// Pins 20261012010553_rls_staff_loan_advances.sql: worker advances are visible
// only to the can_run_payout() tier (app_manager / executive_director /
// office_manager). The behaviour itself is proven against Postgres by
// supabase/tests/loans/03_rls.sql (scripts/verify-loan-sql.sh); this only keeps
// the clauses from being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(
  process.cwd(),
  "supabase/migrations/20261012010553_rls_staff_loan_advances.sql",
);
const sql = fs.readFileSync(FILE, "utf8");
// Executable part only — the rollback block is commented out.
const live = sql
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("--"))
  .join("\n");

function fnBody(name) {
  const start = live.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = live.indexOf("$function$;", start);
  return live.slice(start, end);
}

describe("worker advances are closed to non-payroll logins", () => {
  it("turns RLS on for staff_loan and staff_loan_installment", () => {
    expect(live).toMatch(/alter table public\.staff_loan\s+enable row level security;/);
    expect(live).toMatch(/alter table public\.staff_loan_installment\s+enable row level security;/);
  });

  it("gates both tables on can_run_payout() for every command", () => {
    for (const [policy, table] of [
      ["staff_loan_payout_tier", "staff_loan"],
      ["staff_loan_installment_payout_tier", "staff_loan_installment"],
    ]) {
      const re = new RegExp(
        `create policy ${policy} on public\\.${table}\\s+for all to authenticated\\s+` +
          `using \\(\\(select public\\.can_run_payout\\(\\)\\)\\)\\s+` +
          `with check \\(\\(select public\\.can_run_payout\\(\\)\\)\\);`,
      );
      expect(live).toMatch(re);
    }
  });

  it("checks can_run_payout() inside the three SECURITY DEFINER readers", () => {
    expect(fnBody("get_loans_overview")).toMatch(/where \(select public\.can_run_payout\(\)\)\s+and /);
    expect(fnBody("get_staff_loans_detail")).toMatch(/where \(select public\.can_run_payout\(\)\)\s+and l\.staff_id = p_staff_id/);
    expect(fnBody("get_loan_schedule")).toMatch(
      /begin\s+if not public\.can_run_payout\(\) then\s+raise exception 'Not authorized to view worker advances' using errcode = '42501';/,
    );
  });

  it("touches no other loan table and changes no grant", () => {
    expect(live).not.toMatch(/staff_loan_payment\s+(enable|disable)/);
    expect(live).not.toMatch(/on public\.staff_loan_(payment|event)\b/);
    expect(live).not.toMatch(/\b(grant|revoke)\b/i);
  });

  it("keeps a rollback block", () => {
    expect(sql).toMatch(/-- drop policy if exists staff_loan_payout_tier on public\.staff_loan;/);
    expect(sql).toMatch(/-- alter table public\.staff_loan\s+disable row level security;/);
    for (const fn of ["get_loans_overview", "get_staff_loans_detail", "get_loan_schedule"]) {
      expect(sql).toContain(`-- CREATE OR REPLACE FUNCTION public.${fn}(`);
    }
  });
});
