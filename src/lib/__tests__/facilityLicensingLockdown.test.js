import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
import {
  canViewFacilityLicensing, canViewOperationsTab, FACILITY_LICENSING_ROLES,
  FACILITY_LICENSING_OPERATIONS_TABS, canViewLicensing, canViewFacilityLease, canViewFacilityOpsRecords,
} from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261009143828_facility_licensing_lockdown.sql";
const sqlOnly = (s) => s.replace(/--[^\n]*/g, "").replace(/comment on [\s\S]*?';/gi, "");

const ALL_ROLES = [
  "app_manager", "executive_director", "home_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_admin", "caregiver", null, undefined,
];
const ALLOWED = new Set(["executive_director", "app_manager", "home_director", "compliance_manager", "office_manager"]);
// The tab ids in OperationsTab.jsx's OPERATIONS_TABS (that file imports React
// components, so the ids are read from its source rather than imported).
// Only the OPERATIONS_TABS array: Fire Extinguishers is appended separately by its own role rule (fireExtinguisher.test.js).
const OPERATIONS_TAB_IDS = [...read("src/components/carehome/operations/OperationsTab.jsx")
  .split("export const OPERATIONS_TABS = [")[1].split("];")[0]
  .matchAll(/\{\s*id:\s*"([a-z_]+)",\s*label:/g)].map((m) => m[1]);

describe("care-home licensing access (client)", () => {
  it("exactly the five roles, by role", () => {
    for (const role of ALL_ROLES) expect(canViewFacilityLicensing(role), String(role)).toBe(ALLOWED.has(role));
  });

  it("roles that lose the tabs: accounting_manager, resident_services_coordinator, placement_agent", () => {
    for (const role of ["accounting_manager", "resident_services_coordinator", "placement_agent"]) {
      expect(canViewFacilityLicensing(role), role).toBe(false);
    }
  });

  // Lease is gated too, by its OWN rule (facility_lease row security, migration 20261212191500; see facilityLeaseGate.test.js).
  it("only Licenses, Licensing and Lease are gated; every other Operations sub-tab is unchanged for every role", () => {
    expect(OPERATIONS_TAB_IDS).toEqual(
      ["utilities", "lease", "licenses", "associations", "services", "maintenance", "insurance", "licensing"],
    );
    expect([...FACILITY_LICENSING_OPERATIONS_TABS].sort()).toEqual(["licenses", "licensing"]);
    for (const role of ALL_ROLES) {
      for (const tab of OPERATIONS_TAB_IDS) {
        const expected = FACILITY_LICENSING_OPERATIONS_TABS.has(tab) ? ALLOWED.has(role)
          : tab === "lease" ? canViewFacilityLease(role)
          : canViewFacilityOpsRecords(role);
        expect(canViewOperationsTab(tab, role), `${role}/${tab}`).toBe(expected);
      }
    }
  });

  it("a seat with no Operations sub-tab gets a plain message, never a crash (the screen guards tabs.length)", () => {
    // Since the 2026-12-17 ops-records gate a seat can have none; OperationsTab shows "not available for your role".
    expect(fs.readFileSync(path.join(ROOT, "src/components/carehome/operations/OperationsTab.jsx"), "utf8")).toMatch(/tabs\.length === 0/);
  });

  it("separate from the #903 Licensing section: canViewLicensing keeps its own list (Team Lead added 2026-12-07)", () => {
    for (const role of ALL_ROLES) {
      expect(canViewLicensing(role), String(role))
        .toBe(["executive_director", "app_manager", "home_director", "compliance_manager"].includes(role));
    }
  });

  it("the screens gate by role through these helpers, not by tab grant", () => {
    const ops = read("src/components/carehome/operations/OperationsTab.jsx");
    expect(ops).toMatch(/OPERATIONS_TABS\.filter\(t => canViewOperationsTab\(t\.id, functionalRole\)\)/);
    expect(ops).toMatch(/\{tabs\.map\(/);
    expect(ops).not.toMatch(/tab_?access|tabAccess/i);
    const detail = read("src/pages/CareHomeDetail.jsx");
    expect(detail).toMatch(/resolvedFacilityId && showLicensingChips && \(\s*<FacilityLicensingChips/);
    expect(detail).toMatch(/const showLicensingChips = canViewFacilityLicensing\(functionalRole\)/);
    const docs = read("src/components/carehome/CareHomeDocumentsTab.jsx");
    expect(docs).toMatch(/canViewOperationsTab\(targetTab, functionalRole\)/);
  });
});

describe("care-home licensing access (migration)", () => {
  const raw = read(MIGRATION);
  const sql = sqlOnly(raw);

  it("SQL role list matches FACILITY_LICENSING_ROLES", () => {
    const fn = sql.match(/create or replace function public\.is_facility_licensing_access\(\)[\s\S]*?\$\$;/i)[0];
    expect(fn).toMatch(/security definer/i);
    expect(fn).toMatch(/set search_path = public, pg_temp/i);
    expect(fn).toMatch(/up\.is_active/);
    const roles = [...fn.match(/assigned_role in \(([\s\S]*?)\)/i)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(roles.sort()).toEqual([...FACILITY_LICENSING_ROLES].sort());
    expect(sql).toMatch(/revoke all on function public\.is_facility_licensing_access\(\) from public, anon;/i);
    expect(sql).toMatch(/grant execute on function public\.is_facility_licensing_access\(\) to authenticated;/i);
  });

  it("five whole tables: old open policy dropped, one predicate policy for read and write", () => {
    for (const t of ["facility_license", "facility_licensing_visit", "facility_licensing_allegation",
      "facility_licensing_deficiency", "facility_licensing_penalty"]) {
      expect(sql, t).toMatch(new RegExp(`drop policy if exists ${t}_authenticated_all on public\\.${t};`));
      expect(sql, t).toMatch(new RegExp(
        `create policy ${t}_facility_licensing_access on public\\.${t}\\s+for all to authenticated\\s+` +
        "using \\(public\\.is_facility_licensing_access\\(\\)\\)\\s+with check \\(public\\.is_facility_licensing_access\\(\\)\\);",
      ));
    }
  });

  it("facility_document and the bucket: restrictive, licensing_visit only; the open policies are not dropped", () => {
    expect(sql).not.toMatch(/drop policy if exists facility_document_authenticated_all/);
    expect(sql).not.toMatch(/drop policy if exists (app_buckets_all|facility_documents_auth_)/);
    expect(sql).toMatch(/create policy facility_document_licensing_visit_access on public\.facility_document\s+as restrictive/);
    expect(sql).toMatch(/create policy facility_documents_licensing_visit_access on storage\.objects\s+as restrictive/);
    expect((sql.match(/entity_type is distinct from 'licensing_visit' or public\.is_facility_licensing_access\(\)/g) || []).length).toBe(2);
    expect((sql.match(/\(storage\.foldername\(name\)\)\[2\] is distinct from 'licensing_visit'/g) || []).length).toBe(2);
    expect((sql.match(/bucket_id is distinct from 'facility-documents'/g) || []).length).toBe(2);
  });

  it("anon loses every grant on the six tables", () => {
    for (const t of ["facility_license", "facility_licensing_visit", "facility_licensing_allegation",
      "facility_licensing_deficiency", "facility_licensing_penalty", "facility_document"]) {
      expect(sql, t).toMatch(new RegExp(`revoke all on table public\\.${t}\\s+from anon;`));
    }
  });

  it("touches no #903, lawsuit or permit object and no other predicate", () => {
    expect(sql).not.toMatch(/licensing_item|licensing_stage|licensing_update|licensing_document|licensing_audit|licensing-documents/);
    expect(sql).not.toMatch(/legal_|permit_|is_licensing_access|is_licensing_admin|is_legal_exec|is_exec_projects_access/);
    expect(sql).not.toMatch(/\balter table\b|\bgrant (select|insert|update|delete|all) on table\b/i);
  });
});
