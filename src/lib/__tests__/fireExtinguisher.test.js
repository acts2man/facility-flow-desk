import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  COMPLETE_BY_DAYS, FIRE_EXTINGUISHER_ROLES, REMINDER_LEAD_DAYS, addDays, canDeleteFireExtinguisher,
  canViewFireExtinguishers, currentRecord, daysBetween, expirationStatus, validateRecord,
} from "@/lib/fireExtinguisher";
import { ENTITY_TYPES, operationsTabForEntityType } from "@/lib/facilityDocumentsData";

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const MIG = read("supabase/migrations/20261215183500_fire_extinguisher_service.sql");

describe("fire extinguisher rules match the migration", () => {
  it("role list is the array in can_use_fire_extinguisher_records()", () => {
    const body = MIG.split("function public.can_use_fire_extinguisher_records()")[1].split("$$;")[0];
    const arr = body.split("any (array[")[1].split("])")[0];
    const sqlRoles = [...arr.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(sqlRoles).toEqual([...FIRE_EXTINGUISHER_ROLES].sort());
  });

  it("lead and complete-by days are fire_extinguisher_rule()", () => {
    expect(MIG).toMatch(new RegExp(`'reminder_lead_days'\\s+then ${REMINDER_LEAD_DAYS}`));
    expect(MIG).toMatch(new RegExp(`'complete_by_days'\\s+then ${COMPLETE_BY_DAYS}`));
    expect(REMINDER_LEAD_DAYS).toBe(60);
  });

  it("the facility_document CHECK and the client list both carry fire_extinguisher", () => {
    expect(MIG).toMatch(/'licensing_visit', 'fire_extinguisher'\]/);
    expect(ENTITY_TYPES).toContain("fire_extinguisher");
    expect(operationsTabForEntityType("fire_extinguisher")).toBe("fire_extinguishers");
  });

  it("the new table is locked (secure by default)", () => {
    expect(MIG).toMatch(/alter table public\.facility_fire_extinguisher_service enable row level security/);
    expect(MIG).toMatch(/revoke all on public\.facility_fire_extinguisher_service from public, anon/);
    expect(MIG).not.toMatch(/using \(true\)/);
  });
});

describe("who sees the tab", () => {
  it("the listed roles and platform admins; never an overseer, placement agent or caregiver", () => {
    for (const r of FIRE_EXTINGUISHER_ROLES) expect(canViewFireExtinguishers(r, "user")).toBe(true);
    for (const r of ["home_overseer", "placement_agent", "caregiver", "it_department", null, undefined]) {
      expect(canViewFireExtinguishers(r, "user"), String(r)).toBe(false);
    }
    expect(canViewFireExtinguishers(null, "admin")).toBe(true);
    expect(canViewFireExtinguishers("home_overseer", "admin")).toBe(false);
  });
  it("only platform admins delete", () => {
    expect(canDeleteFireExtinguisher("admin")).toBe(true);
    expect(canDeleteFireExtinguisher("user")).toBe(false);
  });
});

describe("status", () => {
  const today = "2026-12-15";
  it("picks the latest expiration as current", () => {
    expect(currentRecord([{ id: 1, expiration_date: "2026-01-01" }, { id: 2, expiration_date: "2027-03-01" }]).id).toBe(2);
    expect(currentRecord([])).toBeNull();
  });
  it("tones: green beyond 60 days, amber inside, red after", () => {
    expect(expirationStatus({ expiration_date: "2027-03-01" }, today).tone).toBe("green");
    const amber = expirationStatus({ expiration_date: "2027-02-13" }, today);
    expect(amber.tone).toBe("amber");
    expect(amber.days).toBe(60);
    expect(amber.completeBy).toBe("2027-01-30");
    expect(expirationStatus({ expiration_date: "2026-12-12" }, today).label).toBe("Expired 3 days ago");
    expect(expirationStatus(null, today).tone).toBe("grey");
  });
  it("date helpers cross month and year ends", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(addDays("2027-01-10", -14)).toBe("2026-12-27");
  });
  it("validation", () => {
    expect(validateRecord({ expiration_date: "" })).toMatch(/expiration date/);
    expect(validateRecord({ service_date: "2027-01-02", expiration_date: "2027-01-01" })).toMatch(/cannot be before/);
    expect(validateRecord({ service_date: "2026-12-01", expiration_date: "2027-12-01" })).toBeNull();
  });
});
