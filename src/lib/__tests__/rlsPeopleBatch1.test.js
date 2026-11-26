// People lane batch 1: six resident-profile tables closed to can_open_resident_records() seats.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const migFile = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith("_rls_people_batch1_resident_profile_tables.sql"));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", migFile), "utf8");
const SQL = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const PROOF = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_people_batch1/01_rollback_test.sql"), "utf8");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", migFile.replace("_rls_people_batch1", "_rollback_rls_people_batch1")), "utf8");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const TABLES = ["resident_stay", "resident_income_pathway", "resident_income_step", "lic602_record", "lic603_record", "lic625_record"];

describe("people batch 1: resident-profile tables", () => {
  it("is stamped after the live ledger head (20261126045000) and every open PR seen on 2026-11-26 (newest 20261126050200)", () => {
    expect(migFile.slice(0, 14) > "20261126050200").toBe(true);
  });

  it("drops every open policy, leaves none open, and gates everything on can_open_resident_records()", () => {
    expect(SQL).not.toMatch(/using \(true\)|with check \(true\)/);
    expect(SQL).toMatch(/drop policy if exists authenticated_all on public\.resident_stay/);
    expect(SQL).toMatch(/drop policy if exists authenticated_all on public\.resident_income_pathway/);
    expect(SQL).toMatch(/drop policy if exists authenticated_all on public\.resident_income_step/);
    expect(SQL).toMatch(/'_authenticated_all'|t \|\| '_authenticated_all'/);
    const gates = SQL.match(/public\.can_open_resident_records\(\)/g) ?? [];
    expect(gates.length).toBeGreaterThanOrEqual(8);
    expect(SQL).not.toMatch(/for delete/);
  });

  it("each table gets exactly the commands a screen uses, no more", () => {
    expect(SQL).toMatch(/revoke insert, update, delete on public\.resident_stay from authenticated/);
    expect(SQL).toMatch(/revoke insert, update, delete on public\.resident_income_pathway from authenticated/);
    expect(SQL).toMatch(/revoke insert, delete on public\.resident_income_step from authenticated/);
    expect(SQL).toMatch(/resident_income_step_update/);
    expect(SQL).toMatch(/for insert to authenticated with check/);
    expect(SQL).toMatch(/revoke delete on public\.%I from authenticated/);
  });

  it("no care-home screen imports the components that read these tables", () => {
    const limited = read("src/components/residents/LimitedResidentView.jsx");
    for (const name of ["IncomeTab", "StayHistorySection", "LIC602", "LIC603", "LIC625", "ComplianceTab"]) expect(limited).not.toContain(name);
  });

  it("the only client writers are the full-profile sections the gate covers", () => {
    const writers = ["src/components/compliance/LIC602Section.jsx", "src/components/compliance/LIC603Section.jsx", "src/components/compliance/LIC625Section.jsx", "src/components/resident/IncomeTab.jsx"];
    for (const f of writers) expect(fs.existsSync(path.join(ROOT, f))).toBe(true);
    // no client code deletes from, or writes to, resident_stay / resident_income_pathway
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "__tests__") walk(p); } else if (/\.(jsx?|tsx?)$/.test(e.name)) { const s = fs.readFileSync(p, "utf8"); if (/entities\.(ResidentStay|ResidentIncomePathway)\.(create|update|delete|bulkCreate|upsert)/.test(s)) hits.push(p); if (/entities\.(LIC602Record|LIC603Record|LIC625Record|ResidentStay|ResidentIncomePathway|ResidentIncomeStep)\.delete/.test(s)) hits.push(p); } } };
    walk(path.join(ROOT, "src"));
    expect(hits).toEqual([]);
  });

  it("the proof covers all six tables, simulated care-home seats and a Residents-tab holder, and always rolls back", () => {
    for (const t of TABLES) expect(PROOF).toContain(`'${t}'`);
    for (const seat of ["caregiver", "care_home_staff", "home_admin", "home_director", "it_department", "home_director_residents_tab"]) expect(PROOF).toContain(`'${seat}'`);
    expect(PROOF).toMatch(/raise exception 'PEOPLE-BATCH1 PROOF/);
    expect(PROOF).toMatch(/generate_compliance_alerts/);
  });

  it("the rollback reopens exactly these six tables and is not in the migrations folder", () => {
    for (const t of TABLES) expect(RB).toContain(`'${t}'`);
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations", migFile.replace("_rls_people_batch1", "_rollback_rls_people_batch1")))).toBe(false);
  });
});
