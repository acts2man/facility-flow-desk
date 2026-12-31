import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  OVERSEER_READ_ONLY_TAB_IDS, OVERSEER_OVERVIEW_LOCKED_FIELDS,
} from "@/lib/overseerAccess";
import { OVERSEER_RESIDENT_TABS, OVERSEER_TAB_LABELS, overseerTabOrDefault } from "@/lib/overseerResident";

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const MIG = read("supabase/migrations/20261216224500_overseer_edit_home_info.sql");
const code = (s) => s.replace(/--.*$/gm, "");

describe("overseer edits her home's contact facts (2026-12-16)", () => {
  it("the Overview is no longer read only for her; name and licence number stay locked", () => {
    expect(OVERSEER_READ_ONLY_TAB_IDS).not.toContain("overview");
    expect(OVERSEER_OVERVIEW_LOCKED_FIELDS.sort()).toEqual(["care_home_license_number", "name"]);
  });
  it("the page passes the locked list only for the overseer, and keeps practice / closed portal read only", () => {
    const page = read("src/pages/CareHomeDetail.jsx");
    expect(page).toMatch(/overviewReadOnly = isOverseer && \(practiceMode \|\| portalClosedForOverseer/);
    expect(page).toMatch(/lockedFields=\{isOverseer \? OVERSEER_OVERVIEW_LOCKED_FIELDS : undefined\}/);
  });
  it("the Overview writes the real facility column (phone), not facility_phone", () => {
    const tab = read("src/components/carehome/OverviewTab.jsx");
    expect(tab).not.toMatch(/Facility\.update\([^)]*facility_phone/);
    expect(tab).toMatch(/\{ phone: v \}/);
  });
  it("the migration allows only the short column lists, never insert or delete, and only on her homes", () => {
    const c = code(MIG);
    expect(c).toMatch(/'care_home' then array\['admin_staff', 'address', 'notes', 'region'\]/);
    expect(c).toMatch(/'facility'\s+then array\['phone', 'facility_email'\]/);
    expect(c).toMatch(/care_home_overseer_insert_lock[\s\S]*?with check \(not \(select public\.overseer_lock_applies\(\)\)\)/);
    expect(c).toMatch(/facility_overseer_insert_lock[\s\S]*?with check \(not \(select public\.overseer_lock_applies\(\)\)\)/);
    expect(c).toMatch(/care_home_overseer_update_lock[\s\S]*?overseer_home_facility_ok\(facility_id\)[\s\S]*?with check[\s\S]*?overseer_home_facility_ok\(facility_id\)/);
    expect(c).toMatch(/facility_overseer_update_lock[\s\S]*?overseer_home_facility_ok\(id\)[\s\S]*?with check[\s\S]*?overseer_home_facility_ok\(id\)/);
    expect(c).not.toMatch(/\bdelete\b.*policy|for delete/i);
    expect(c).not.toMatch(/security definer|drop table|truncate|alter column/i);
  });
});

describe("Hold History is its own tab (no longer inside Billing)", () => {
  it("the overseer's resident page lists a Hold History tab before Assignment History", () => {
    expect(OVERSEER_RESIDENT_TABS).toContain("holds");
    expect(OVERSEER_RESIDENT_TABS.indexOf("holds")).toBe(OVERSEER_RESIDENT_TABS.indexOf("history") - 1);
    expect(OVERSEER_TAB_LABELS.holds).toBe("Hold History");
    expect(overseerTabOrDefault("holds")).toBe("holds");
    expect(overseerTabOrDefault("billing")).toBe("notes");
  });
  it("her copy is read only; the staff page and the banner link use the new tab", () => {
    const view = read("src/components/residents/OverseerResidentView.jsx");
    expect(view).toMatch(/<HoldHistory[^>]*readOnly( canAddDischargeDocs)? \/>/);
    const hh = read("src/components/billing/HoldHistory.jsx");
    expect(hh).toMatch(/!readOnly && <Button/);
    const staff = read("src/pages/ResidentDetail.jsx");
    expect(staff).toContain('<TabsTrigger value="holds">Hold History</TabsTrigger>');
    expect(staff).toContain('onViewHistory={() => setActiveTab("holds")}');
    const billing = read("src/components/billing/ResidentBillingTab.jsx");
    expect(billing).not.toContain("HoldHistory");
  });
});
