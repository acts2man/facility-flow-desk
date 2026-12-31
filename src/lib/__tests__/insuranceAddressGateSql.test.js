import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { INSURANCE_ADDRESS_ROLES } from "@/lib/permissions";

const sql = readFileSync("supabase/migrations/20261225140000_insurance_mailing_address_gate.sql", "utf8");

describe("save_insurance_mailing_address gate (SQL twin of canVerifyInsuranceAddress)", () => {
  it("lists exactly the roles the button allows", () => {
    const m = sql.match(/_has_functional_role\(array\[([^\]]*)\]\)\s*\n\s*or public\.is_exec/);
    const roles = m[1].split(",").map((r) => r.trim().replace(/'/g, ""));
    expect(roles.sort()).toEqual([...INSURANCE_ADDRESS_ROLES].sort());
  });
  it("sets the confirmed-by name in the database and revokes anon", () => {
    expect(sql).toContain("v_by := 'Leadership'");
    expect(sql).toContain("address_verified_by = v_by");
    expect(sql).toMatch(/revoke all on function public\.save_insurance_mailing_address[^;]*from public, anon/);
  });
});
