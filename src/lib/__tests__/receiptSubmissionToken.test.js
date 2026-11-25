import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const page = fs.readFileSync(path.resolve(__dirname, "../../pages/ReceiptSubmission.jsx"), "utf8");
const migration = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261125230253_rls_close_receipt_pending.sql"),
  "utf8",
);

describe("receipt page reaches receipt_pending only through the token functions", () => {
  it("never reads or writes the table or bank_transaction directly", () => {
    expect(page).not.toMatch(/entities\.ReceiptPending/);
    expect(page).not.toMatch(/entities\.BankTransaction/);
  });
  it("calls both token functions", () => {
    expect(page).toContain('"receipt_submission_get"');
    expect(page).toContain('"receipt_submission_submit"');
  });
  it("the migration locks the table to the finance gate and revokes anon on both functions", () => {
    expect(migration).toMatch(/enable row level security/);
    expect(migration).toMatch(/can_use_billing_money_tables/);
    expect(migration).toMatch(/revoke all on function public\.receipt_submission_get\(text\) from public, anon/);
    expect(migration).toMatch(/revoke all on function public\.receipt_submission_submit\(.*\) from public, anon/);
    expect(migration).not.toMatch(/using \(true\)/);
  });
  it("only one function parameter list matches between page call and SQL", () => {
    for (const p of ["p_token", "p_receipt_url", "p_receipt_urls", "p_gl_code", "p_facility_id", "p_notes", "p_splits"]) {
      expect(page).toContain(p);
      expect(migration).toContain(p);
    }
  });
});
