// Pins the safety properties of the lead-to-resident carry-over migration (20261215181000).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const sql = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261215181000_lead_carry_over_at_conversion.sql"),
  "utf8",
);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("lead carry-over migration", () => {
  it("locks the log table: RLS on, no client grant, no policy", () => {
    expect(code).toMatch(/alter table public\.lead_carry_over_item enable row level security/);
    expect(code).toMatch(/revoke all on table public\.lead_carry_over_item from public, anon, authenticated/);
    expect(code).not.toMatch(/create policy/i);
    expect(code).not.toMatch(/grant [a-z, ]+ on table public\.lead_carry_over_item/i);
  });

  it("no client role can run the copy function or the trigger function", () => {
    expect(code).toMatch(/revoke all on function public\.lead_carry_over\(uuid, boolean, boolean\) from public, anon, authenticated/);
    expect(code).toMatch(/revoke all on function public\.lead_carry_over_on_convert\(\) from public, anon, authenticated/);
    expect(code).not.toMatch(/grant execute on function public\.lead_carry_over/);
  });

  it("defaults to a dry run and only the backfill may accept a resident without source_lead_id", () => {
    expect(code).toMatch(/p_dry_run boolean default true/);
    expect(code).toMatch(/p_allow_unlinked boolean default false/);
    expect(code).toMatch(/lead_carry_over\(new\.id, false, false\)/);
  });

  it("fires only when a lead is first linked to a resident, and never blocks the conversion", () => {
    expect(code).toMatch(/after update of converted_resident_id on public\.lead/);
    expect(code).toMatch(/when \(old\.converted_resident_id is null and new\.converted_resident_id is not null\)/);
    expect(code).toMatch(/exception when others then\s+raise warning/);
  });

  it("is idempotent per lead + kind + source and touches no billing table", () => {
    expect(code).toMatch(/unique \(lead_id, kind, source_key\)/);
    for (const t of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "invoice_line_item"]) {
      expect(code).not.toContain(t);
    }
  });

  it("maps every pre-assessment flag it reads, except medication management", () => {
    const read = [...code.matchAll(/v_pa\.flag_([a-z_]+) then/g)].map((m) => m[1]);
    expect(read.length).toBe(15);
    expect(read).not.toContain("medication_mgmt");
    for (const k of read) expect(code).toMatch(new RegExp(`when '${k}'\\s+then '`));
  });
});
