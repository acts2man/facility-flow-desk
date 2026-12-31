import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Pins the 1099-MISC rent source added by migration 20261226201500.
const sql = readFileSync(
  join(process.cwd(), "supabase/migrations/20261226201500_form_1099_misc_rent_from_bank.sql"),
  "utf8",
);

describe("1099-MISC rent from coded bank lines", () => {
  it("counts only the 510 Rent / Lease part of debits", () => {
    expect(sql).toMatch(/c\.code = '510'/);
    expect(sql).toMatch(/t\.direction = 'debit'/);
  });

  it("counts a payee line only for vendors set up for misc_rent, and never also by the landlord table", () => {
    expect(sql).toMatch(/v\.form_1099_type = 'misc_rent'/);
    expect(sql).toMatch(/WHERE NOT EXISTS \(SELECT 1 FROM public\.form_1099_bank_line_payee s\s+WHERE s\.bank_transaction_id = bl\.id\)/);
  });

  it("leaves out a line a contractor check already stands for", () => {
    expect(sql).toMatch(/cr\.matched_bank_transaction_id = t\.id\s+AND cr\.check_type = 'contractor' AND cr\.status <> 'void'/);
  });

  it("counts listed landlord rows only while they add up to the line's rent", () => {
    expect(sql).toMatch(/SUM\(s2\.amount\)[\s\S]*= bl\.rent_amount/);
  });

  it("keeps the landlord table locked", () => {
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on table public\.form_1099_bank_line_payee from public, anon, authenticated/);
    expect(sql).not.toMatch(/create policy/i);
  });

  it("adds the new source to rows_all", () => {
    expect(sql).toMatch(/SELECT \* FROM register\s+UNION ALL\s+SELECT \* FROM bank_rent/);
  });
});
