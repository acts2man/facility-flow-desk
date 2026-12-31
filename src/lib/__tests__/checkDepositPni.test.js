import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { checkWho } from "@/lib/checkDeposits";
import { PNI_PAYMENT_METHODS, pniMethodForForm, pniMethodMissing } from "@/lib/pniPaymentMethod";

const MIG = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20270103101700_check_deposit_pni_checks.sql"),
  "utf8",
);

describe("PNI checks reach Check Deposits", () => {
  it("checkWho names PNI-only residents and sources", () => {
    const item = { payments: [], pni_rows: [{ resident: "D. J.", source: "CEPS", amount: 200 }] };
    expect(checkWho(item)).toBe("D. J. · CEPS");
  });

  it("checkWho still works for payment-only items", () => {
    expect(checkWho({ payments: [{ resident: "A", payer: "P" }] })).toBe("A · P");
  });

  it("a new deposit must say how it was paid; edits and purchases never block", () => {
    expect(pniMethodMissing({ isEdit: false, isPurchase: false, method: "" })).toBe(true);
    expect(pniMethodMissing({ isEdit: false, isPurchase: false, method: "check" })).toBe(false);
    expect(pniMethodMissing({ isEdit: true, isPurchase: false, method: "" })).toBe(false);
    expect(pniMethodMissing({ isEdit: false, isPurchase: true, method: "" })).toBe(false);
    expect(pniMethodForForm("bogus")).toBe("");
  });

  it("the form's methods include the value the database queues", () => {
    expect(PNI_PAYMENT_METHODS.map((m) => m.value)).toContain("check");
    expect(MIG).toMatch(/payment_method[^;]*'check'/);
  });

  it("only NEW rows queue (no backfill, edits never queue)", () => {
    expect(MIG).toMatch(/tg_op\s*=\s*'INSERT'/i);
    expect(MIG).not.toMatch(/insert into public\.check_deposit_pni[\s\S]*select[\s\S]*from public\.pni_transaction\s+where/i);
  });

  it("imports and migrations (no login) never queue", () => {
    expect(MIG).toMatch(/auth\.uid\(\) is null/i);
  });

  it("the new table is closed to clients", () => {
    expect(MIG).toMatch(/alter table public\.check_deposit_pni enable row level security/i);
    expect(MIG).toMatch(/revoke all on (table )?public\.check_deposit_pni from public, anon, authenticated/i);
  });
});
