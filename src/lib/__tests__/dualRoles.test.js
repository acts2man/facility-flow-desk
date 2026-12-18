import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setDualRoles, getDualRoles, heldInFull } from "@/lib/dualRoles";
import {
  canRecordWeeklyInsuranceCheck, canChangeRoomType, canViewFacilityLease, canManageIncomePathways, canAccess,
} from "@/lib/permissions";
import { canUseMcLtTrack } from "@/lib/mcLongTermTrack";
import { getAccessibleDepartments } from "@/lib/threadAccess";
import { isRestrictedAlertRole, filterVisibleAlerts } from "@/lib/alertVisibility";

afterEach(() => setDualRoles([]));

describe("dual-role holders (Team Lead + RSC)", () => {
  it("a Team Lead with no dual role is unchanged", () => {
    expect(canRecordWeeklyInsuranceCheck("compliance_manager")).toBe(false);
    expect(canUseMcLtTrack("compliance_manager")).toBe(false);
    expect(canChangeRoomType("compliance_manager")).toBe(false);
    expect(canManageIncomePathways("compliance_manager")).toBe(false);
    expect(canViewFacilityLease("compliance_manager")).toBe(false);
    expect(isRestrictedAlertRole("compliance_manager")).toBe(true);
    expect(getAccessibleDepartments({ role: "user" }, "compliance_manager")).toEqual([]);
  });

  it("a Team Lead holding RSC in full gets every RSC gate and keeps the Team Lead ones", () => {
    setDualRoles(["resident_services_coordinator"]);
    expect(canRecordWeeklyInsuranceCheck("compliance_manager")).toBe(true);
    expect(canUseMcLtTrack("compliance_manager")).toBe(true);
    expect(canChangeRoomType("compliance_manager")).toBe(true);
    expect(canManageIncomePathways("compliance_manager")).toBe(true);
    expect(canViewFacilityLease("compliance_manager")).toBe(true);
    expect(canAccess("compliance_manager", "user", "/weekly-insurance-check")).toBe(true);
    expect(getAccessibleDepartments({ role: "user" }, "compliance_manager").sort())
      .toEqual(["accounting", "billing", "placement", "resident_services"]);
    // Team Lead function stays
    expect(heldInFull("compliance_manager", ["compliance_manager"])).toBe(true);
  });

  it("alerts: the trimmed Team Lead view lifts, so billing and placement alerts show", () => {
    const alerts = [{ id: 1, alert_domain: "billing", assigned_role: "resident_services_coordinator" }];
    expect(filterVisibleAlerts(alerts, { functionalRole: "compliance_manager", userId: "u", isAdmin: false })).toHaveLength(0);
    setDualRoles(["resident_services_coordinator"]);
    expect(isRestrictedAlertRole("compliance_manager")).toBe(false);
    expect(filterVisibleAlerts(alerts, { functionalRole: "compliance_manager", userId: "u", isAdmin: false })).toHaveLength(1);
  });

  it("clearing (view as) removes it", () => {
    setDualRoles(["resident_services_coordinator"]);
    setDualRoles([]);
    expect(getDualRoles()).toEqual([]);
  });
});

describe("dual-role migration", () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261218184500_dual_role_holders.sql"), "utf8");
  it("locks the table and seeds only Julie's RSC role", () => {
    expect(sql).toMatch(/alter table public\.functional_dual_role enable row level security/);
    expect(sql).toMatch(/revoke all on public\.functional_dual_role from public, anon, authenticated/);
    expect((sql.match(/insert into public\.functional_dual_role/g) || []).length).toBe(1);
    expect(sql).toMatch(/'jvunimatana@gmail\.com', 'resident_services_coordinator'/);
  });
  it("every redefined gate asks dual_role_holder (or reads the table)", () => {
    for (const fn of ["can_change_room_type", "can_manage_income_pathways", "can_read_facility_lease",
      "can_read_facility_ops_reserve_records", "can_record_weekly_insurance_check", "can_use_mc_lt_track"]) {
      const body = sql.split(`create or replace function public.${fn}()`)[1].split("$function$;")[0];
      expect(body, fn).toMatch(/dual_role_holder\(array\['resident_services_coordinator'\]\)/);
    }
  });
});
