import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  USUAL_PAYMENT_METHOD_VALUES,
  residentPayerIds,
  usualPaymentMethodLabel,
} from "@/lib/usualPaymentMethod";

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261214224500_collections_usual_payment_method.sql"),
  "utf8",
);

describe("usual payment method (TKT-01039)", () => {
  it("client values match the table CHECK and the setter", () => {
    const check = MIGRATION.match(/method\s+text not null check \(method in \(([^)]*)\)\)/);
    const sqlValues = check[1].split(",").map((v) => v.trim().replace(/'/g, ""));
    expect(sqlValues).toEqual(USUAL_PAYMENT_METHOD_VALUES);
    expect(MIGRATION).toContain(`if v_method not in (${sqlValues.map((v) => `'${v}'`).join(", ")})`);
  });

  it("only drops pre-due and inside-grace rows from the worklist", () => {
    expect(MIGRATION).toMatch(/w\.reason in \('pre_due_manual', 'due_now'\)/);
    expect(MIGRATION).toMatch(/and not public\.collections_pays_automatically\(ai\.resident_id, ai\.payer_alias_id\)\n  group by/);
    // post_due / repeat / broken_promise / plan_missed are never filtered by it
    const uses = MIGRATION.match(/collections_pays_automatically\(ai\./g) || [];
    expect(uses.length).toBe(2);
  });

  it("is locked: finance-read only, no direct write, gated setter, no anon", () => {
    expect(MIGRATION).toMatch(/enable row level security/);
    expect(MIGRATION).toMatch(/revoke all on table public\.collection_usual_payment_method from public, anon, authenticated/);
    expect(MIGRATION).toMatch(/grant select on table public\.collection_usual_payment_method to authenticated/);
    expect(MIGRATION).toMatch(/using \(\(select public\.can_use_billing_money_tables\(\)\)\)/);
    expect(MIGRATION).toMatch(/if not public\.can_use_billing_money_tables\(\) then/);
    expect(MIGRATION).toMatch(/revoke all on function public\.collections_set_usual_payment_method\(uuid, uuid, text, text\) from public, anon/);
    expect(MIGRATION).toMatch(/revoke all on function public\.build_collections_worklist\(date, boolean\) from public, anon, authenticated/);
    expect(MIGRATION).not.toMatch(/billing_profile/);
  });

  it("lists each payer once, from invoices and cases", () => {
    expect(
      residentPayerIds({
        invoices: [{ payer_alias_id: "b" }, { payer_alias_id: "a" }, { payer_alias_id: null }],
        cases: [{ payer_alias_id: "b" }, { payer_alias_id: "c" }],
      }),
    ).toEqual(["a", "b", "c"]);
    expect(residentPayerIds()).toEqual([]);
  });

  it("labels unknown values as no usual method", () => {
    expect(usualPaymentMethodLabel("zelle")).toBe("Zelle");
    expect(usualPaymentMethodLabel(undefined)).toMatch(/No usual method/);
  });
});
