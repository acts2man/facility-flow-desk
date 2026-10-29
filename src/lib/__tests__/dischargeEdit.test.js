import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DISCHARGE_TYPE_VALUES } from "@/lib/dischargeTypes";
import { DO_NOT_READMIT_REMOVE_ROLES, canRemoveDoNotReadmit } from "@/lib/doNotReadmit";

const MIGRATION = path.resolve(
  process.cwd(),
  "supabase/migrations/20261029132011_discharge_edit_and_do_not_readmit.sql",
);
const sql = fs.readFileSync(MIGRATION, "utf8");

/** Body of `create or replace function public.<name>(` … up to its closing $fn$. */
function fnBody(name) {
  const re = new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?as \\$fn\\$([\\s\\S]*?)\\$fn\\$`, "i");
  const m = sql.match(re);
  expect(m, `${name} not found in the migration`).toBeTruthy();
  return m[1];
}

describe("Edit discharge — the database function only corrects dates", () => {
  const edit = fnBody("edit_resident_discharge");

  it("accepts exactly the Discharge dialog's types", () => {
    const block = edit.match(/c_types\s+text\[\] := array\[([\s\S]*?)\];/);
    expect(block).toBeTruthy();
    const sqlTypes = [...block[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...sqlTypes].sort()).toEqual([...DISCHARGE_TYPE_VALUES].sort());
  });

  it("never invoices, re-activates billing, or touches beds, holds, PNI or payouts", () => {
    expect(edit).not.toMatch(/generate_discharge_final_invoice|claim_invoice_number/);
    expect(edit).not.toMatch(/(update|insert into|delete from)\s+public\.(bed|resident_hold_event|accounting_invoice|invoice_line_item|pni_transaction|bed_lease_payout_\w+)\b/i);
    expect(edit).not.toMatch(/billing_active\s*=/);
    expect(edit).not.toMatch(/stop_bed_lease_payouts/);
    // billing_profile is touched only for end_date, only on inactive rows.
    const profileUpdate = edit.match(/update public\.billing_profile\s+set([\s\S]*?);/);
    expect(profileUpdate).toBeTruthy();
    expect(profileUpdate[1].trim()).toMatch(/^end_date = p_discharge_date\s+where resident_id = p_resident_id and status = 'inactive' and end_date = v_old$/);
  });

  it("moves assignment / profile end dates only when the old date was not blank", () => {
    expect(edit).toMatch(/if v_old is not null and v_old <> p_discharge_date then[\s\S]*update public\.assignment[\s\S]*update public\.billing_profile[\s\S]*end if;/);
  });
});

describe("Discharge date changed trigger — reminders only", () => {
  const trg = fnBody("resident_discharge_date_changed");

  it("never re-runs Stop Payouts or touches money rows", () => {
    expect(trg).not.toMatch(/stop_bed_lease_payouts\s*\(/);
    expect(trg).not.toMatch(/(update|insert into|delete from)\s+public\.(accounting_invoice|billing_profile|bed_lease_payout_\w+|resident_hold_event|pni_transaction)\b/i);
  });

  it("fires only when the date moves on an already discharged/deceased resident", () => {
    expect(sql).toMatch(/after update of discharge_date on public\.resident[\s\S]*?when \(old\.discharge_date is distinct from new\.discharge_date\s+and new\.status in \('discharged','deceased'\)\s+and coalesce\(old\.status, ''\) in \('discharged','deceased'\)\)/);
  });
});

describe("discharge_resident — only the stay close is added", () => {
  it("closes the open stay after the resident update", () => {
    expect(sql).toMatch(/discharge_reason=p_reason\n   where id=p_resident_id;\n\n  -- ADDED 2026-10-29: close the current stay[\s\S]*?update resident_stay[\s\S]*?is_current\s+= false[\s\S]*?and is_current;/);
  });
});

describe("Do Not Readmit — who may remove", () => {
  it("client list matches public.can_remove_do_not_readmit()", () => {
    const body = fnBody("can_remove_do_not_readmit");
    const m = body.match(/assigned_role in \(([^)]*)\)/);
    expect(m).toBeTruthy();
    const sqlRoles = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect([...sqlRoles].sort()).toEqual([...DO_NOT_READMIT_REMOVE_ROLES].sort());
  });

  it("only Executive Director and App Manager", () => {
    expect(canRemoveDoNotReadmit("executive_director")).toBe(true);
    expect(canRemoveDoNotReadmit("app_manager")).toBe(true);
    for (const r of ["office_manager", "resident_services_coordinator", "home_director", "accounting_manager", null, undefined]) {
      expect(canRemoveDoNotReadmit(r)).toBe(false);
    }
  });

  it("the guard refuses a direct clear and needs a reason to set", () => {
    const guard = fnBody("resident_do_not_readmit_guard");
    expect(guard).toMatch(/coalesce\(old\.do_not_readmit, false\) and not coalesce\(new\.do_not_readmit, false\)[\s\S]*?errcode = '42501'/);
    expect(guard).toMatch(/A reason is required/);
    expect(fnBody("clear_resident_do_not_readmit")).toMatch(/if not public\.can_remove_do_not_readmit\(\) then/);
  });
});
