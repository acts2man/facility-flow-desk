import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { stripServerStamped, isOverseerRole } from "@/lib/overseerResidentFieldsApi";

const sql = fs.readFileSync("supabase/migrations/20261227180000_overseer_resident_fields_save.sql", "utf8");
const read = (p) => fs.readFileSync(p, "utf8");

describe("overseer narrow resident save", () => {
  it("strips the columns the database stamps", () => {
    expect(stripServerStamped({ pcp_status: "override", pcp_override_by: "x", pcp_override_date: "d", pcp_override_resolved_at: null }))
      .toEqual({ pcp_status: "override" });
  });
  it("only the overseer role uses the path", () => {
    expect(isOverseerRole("home_overseer")).toBe(true);
    expect(isOverseerRole("executive_director")).toBe(false);
  });
  it("migration: definer, pg_temp last, public/anon revoked, overseer + home checks, whitelist only", () => {
    expect(sql).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(sql).toMatch(/revoke all on function public\.overseer_resident_fields_save\(uuid, text, jsonb\) from public, anon/);
    expect(sql).toMatch(/overseer_lock_applies\(\)/);
    expect(sql).toMatch(/overseer_can_access_resident\(p_resident::text\)/);
    for (const col of ["ssn", "status", "date_of_birth", "llc_id", "billing"]) expect(sql).not.toMatch(new RegExp(`'${col}[a-z_]*'`));
  });
  it("the three screens send the overseer through the RPC and everyone else through the direct update", () => {
    for (const f of ["PCPSection", "DentistSection", "LanguageMobilitySection"]) {
      const t = read(`src/components/residents/${f}.jsx`);
      expect(t).toMatch(/isOverseerRole\(actualFunctionalRole\)/);
      expect(t).toMatch(/overseerSaveResidentFields/);
    }
    expect(read("src/components/residents/DentistSection.jsx")).toMatch(/base44\.entities\.Resident\.update/);
  });
});
