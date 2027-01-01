// Drift guard: the JS gate (canManageSensitiveResidentData) and its SQL twin (public.can_manage_sensitive_resident_data)
// must name the same roles, and the migration must stay locked the way CLAUDE.md 0B requires.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canManageSensitiveResidentData, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { OVERSEER_MAR_EDIT_ENABLED, canOverseerEditMar } from "@/lib/marPhase";

const ROOT = path.resolve(__dirname, "../../..");
const dir = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(dir).find((f) => f.endsWith("_resident_pharmacy.sql"));
const raw = fs.readFileSync(path.join(dir, file), "utf8");
// SQL with comments stripped, so prose in the header can't satisfy or break a pattern.
const sql = raw.replace(/--[^\n]*/g, "");

function sqlGateRoles() {
  const fn = sql.match(/function public\.can_manage_sensitive_resident_data\(\)[\s\S]*?\$\$;/)[0];
  const arr = fn.match(/array\[([\s\S]*?)\]/)[1];
  return [...arr.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}

describe("gate drift: JS canManageSensitiveResidentData vs SQL can_manage_sensitive_resident_data()", () => {
  it("the migration exists and is later than the live ledger max at the time of writing", () => {
    expect(file).toBeTruthy();
    expect(file.slice(0, 14) > "20261208001700").toBe(true);
    expect(file.slice(0, 14)).not.toBe("20261207222000"); // PR #1440's stamp
  });

  it("the SQL role array equals exactly the roles the JS gate lets in", () => {
    const probe = new Set([
      ...Object.keys(ROLE_NAV_ACCESS),
      "home_overseer", "caregiver", "placement_agent", "accounting_manager", "care_home_staff", "care_home_admin",
      "care_home_director", "executive", "director", "staff", "admin",
    ]);
    const jsAllowed = [...probe].filter((r) => canManageSensitiveResidentData(r, "user")).sort();
    expect(jsAllowed.length).toBeGreaterThan(0);
    expect(sqlGateRoles()).toEqual(jsAllowed);
  });

  it("an additional role never widens the SQL gate (primary role only)", () => {
    const fn = sql.match(/function public\.can_manage_sensitive_resident_data\(\)[\s\S]*?\$\$;/)[0];
    expect(fn).not.toMatch(/additional_roles|_has_functional_role/);
  });

  it("platform-admin fallback matches: admin only when there is no functional role", () => {
    expect(canManageSensitiveResidentData(null, "admin")).toBe(true);
    expect(canManageSensitiveResidentData("caregiver", "admin")).toBe(false);
    expect(canManageSensitiveResidentData(null, "user")).toBe(false);
    const fn = sql.match(/function public\.can_manage_sensitive_resident_data\(\)[\s\S]*?\$\$;/)[0];
    expect(fn).toMatch(/coalesce\(fa\.assigned_role, ''\) = ''\s+and up\.role = 'admin'/);
    expect(fn).toMatch(/up\.is_active/);
    expect(fn).toMatch(/auth\.uid\(\)/);
  });
});

describe("migration is locked by default (CLAUDE.md 0B)", () => {
  it("row security on, anon/PUBLIC revoked, no delete grant or policy", () => {
    expect(sql).toMatch(/alter table public\.pharmacy enable row level security/i);
    expect(sql).toMatch(/revoke all on public\.pharmacy from public, anon/i);
    expect(sql).toMatch(/revoke all on public\.pharmacy from authenticated/i);
    expect(sql).toMatch(/grant select, insert, update on public\.pharmacy to authenticated/i);
    expect(sql).not.toMatch(/grant[^;]*delete[^;]*to\s+authenticated/i);
    expect(sql).not.toMatch(/for delete/i);
    expect(sql).not.toMatch(/grant\b[^;]*\bto\s+(anon|public)\b/i);
    expect(sql).not.toMatch(/create policy[^;]*\bto\s+(anon|public)\b/i);
  });
  it("one policy per command, writes gated, no FOR ALL", () => {
    expect(sql).toMatch(/create policy pharmacy_select_authenticated on public\.pharmacy\s+for select to authenticated/i);
    expect(sql).toMatch(/create policy pharmacy_insert_editor on public\.pharmacy\s+for insert to authenticated\s+with check \(\(select public\.can_manage_sensitive_resident_data\(\)\)\)/i);
    expect(sql).toMatch(/create policy pharmacy_update_editor on public\.pharmacy\s+for update to authenticated\s+using \(\(select public\.can_manage_sensitive_resident_data\(\)\)\)\s+with check \(\(select public\.can_manage_sensitive_resident_data\(\)\)\)/i);
    expect(sql).not.toMatch(/for all/i);
    expect(sql).not.toMatch(/authenticated_all/i);
  });
  it("the gate function is definer with PUBLIC and anon revoked", () => {
    expect(sql).toMatch(/revoke all on function public\.can_manage_sensitive_resident_data\(\) from public, anon/i);
    expect(sql).toMatch(/security definer/i);
  });
  it("seeds exactly the five pharmacies with no contact columns", () => {
    const seed = sql.match(/insert into public\.pharmacy \(([^)]*)\) values([\s\S]*?)on conflict do nothing;/i);
    expect(seed[1].replace(/\s/g, "")).toBe("name,sort_order");
    const names = [...seed[2].matchAll(/\('([^']+)'/g)].map((m) => m[1]);
    expect(names).toEqual(["Kaiser", "VA", "Waterfront Pharmacy", "Galt Pharmacy", "Folsom Pharmacy"]);
  });
  it("adds the six resident columns, nullable, with the other-only-without-pharmacy CHECK, and rewrites no row", () => {
    for (const c of ["pharmacy_id", "pharmacy_other_name", "pharmacy_other_address", "pharmacy_other_phone", "pharmacy_other_fax", "pharmacy_other_email"]) {
      expect(sql).toMatch(new RegExp(`add column if not exists ${c}\\s`, "i"));
    }
    expect(sql).toMatch(/pharmacy_id is null\s+or \(pharmacy_other_name is null/i);
    expect(sql).not.toMatch(/\bupdate\s+public\.resident\b/i);
    expect(sql).not.toMatch(/alter table public\.resident add column[^;]*not null/i);
  });
  it("touches no medication, billing, task or MAR-check object", () => {
    expect(sql).not.toMatch(/public\.(medication|medication_log|accounting_\w+|billing_\w+|payer_alias|task|mar_check\w*|walkthrough\w*)\b/i);
  });
  it("the open read is a reviewed exception", () => {
    const ex = fs.readFileSync(path.join(ROOT, ".github/open-table-exceptions.txt"), "utf8");
    expect(ex).toMatch(/^pharmacy:\s+\S.{15,}/m);
  });
});

describe("the overseer medication switch", () => {
  it("is on (owner decision 2027-01-01) and is separate from the pharmacy pick", () => {
    expect(OVERSEER_MAR_EDIT_ENABLED).toBe(true);
    expect(canOverseerEditMar()).toBe(true);
  });
});
