// Overseer money lock (2026-12-03): an Administrator Overseer reads 0 invoice_line_item and 0 accounting_payment rows, and only
// CARE resident notes. Pins the migration's text. The behaviour itself is proved in a rolled-back run on live:
// supabase/tests/overseer_portal/assemble_money_lock_proof.sh (result in 11_money_lock_PROOF_RESULT.txt).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { OVERSEER_NOTE_TYPE } from "@/lib/overseerResident";

const MIG = "supabase/migrations/20261203172000_overseer_money_lock.sql";
const RB = "supabase/rollbacks/20261203172000_rollback_overseer_money_lock.sql";
const sql = fs.readFileSync(MIG, "utf8");
const code = (t) => t.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const LOCK = "not (select public.overseer_lock_applies())";

describe("overseer money lock migration", () => {
  it("has a unique version and is stamped after the files that define the lock it calls", () => {
    // Global uniqueness (a duplicate collides on schema_migrations_pkey). Stamp order is checked against the migrations this one
    // depends on, not against "no later file exists": a newer migration landing on main must not break this test.
    const name = MIG.split("/").pop();
    const version = name.slice(0, 14);
    const files = fs.readdirSync("supabase/migrations");
    expect(version).toMatch(/^\d{14}$/);
    expect(files.filter((f) => f.startsWith(version))).toHaveLength(1);
    for (const dep of ["20261203155500_overseer_lock_fail_closed.sql", "20261203040000_overseer_portal_core.sql"]) {
      expect(files).toContain(dep);
      expect(dep.slice(0, 14) < version).toBe(true);
    }
  });

  it("creates exactly three RESTRICTIVE policies and nothing else", () => {
    const c = code(sql);
    const creates = c.match(/create policy \w+ on public\.\w+/g);
    expect(creates).toEqual([
      "create policy invoice_line_item_overseer_lock on public.invoice_line_item",
      "create policy accounting_payment_overseer_lock on public.accounting_payment",
      "create policy resident_note_overseer_care_only on public.resident_note",
    ]);
    expect((c.match(/as restrictive for all to authenticated/g) || []).length).toBe(3);
    expect(c).not.toMatch(/\b(alter|grant|revoke|create (or replace )?(function|view|table|trigger))\b/i);
  });

  it("locks both money tables to zero rows for an overseer, reads and writes", () => {
    const c = code(sql);
    for (const t of ["invoice_line_item", "accounting_payment"]) {
      const block = c.slice(c.indexOf(`create policy ${t}_overseer_lock`)).split(";")[0];
      expect(block).toContain(`using (${LOCK})`);
      expect(block).toContain(`with check (${LOCK})`);
    }
  });

  it("limits resident_note to the care type for an overseer, reads and writes, and the screen writes that same type", () => {
    const c = code(sql);
    const block = c.slice(c.indexOf("create policy resident_note_overseer_care_only")).split(";")[0];
    expect(block).toContain(`using (${LOCK} or note_type = 'care')`);
    expect(block).toContain(`with check (${LOCK} or note_type = 'care')`);
    expect(OVERSEER_NOTE_TYPE).toBe("care");
  });

  it("does not touch billing_profile_operational or resident_billing_flag (owner decisions)", () => {
    const c = code(sql);
    expect(c).not.toMatch(/billing_profile_operational|resident_billing_flag/);
  });

  it("the rollback drops exactly the three policies", () => {
    const rb = code(fs.readFileSync(RB, "utf8"));
    expect(rb.match(/drop policy if exists \w+ on public\.\w+/g)).toEqual([
      "drop policy if exists invoice_line_item_overseer_lock on public.invoice_line_item",
      "drop policy if exists accounting_payment_overseer_lock on public.accounting_payment",
      "drop policy if exists resident_note_overseer_care_only on public.resident_note",
    ]);
    expect(rb).not.toMatch(/create |alter |grant |revoke /i);
  });
});
