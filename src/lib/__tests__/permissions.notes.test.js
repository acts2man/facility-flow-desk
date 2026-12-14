import { describe, it, expect } from "vitest";
import { canAccessNoteType, NOTE_TYPES, NOTE_TYPE_MATRIX } from "@/lib/permissions";

const ALL_ROLES = [
  "caregiver", "placement_agent", "accounting_manager", "home_admin",
  "home_director", "office_manager", "executive_director", "app_manager",
  "resident_services_coordinator", "compliance_manager", "it_department",
];

const FULL_ACCESS = [
  "accounting_manager", "home_admin", "home_director", "office_manager",
  "executive_director", "app_manager", "resident_services_coordinator",
  // compliance_manager (Team Lead) joined this list 2026-12-10 by owner decision.
  "compliance_manager",
];

describe("canAccessNoteType — full role × type × action matrix", () => {
  it("has exactly the five note types", () => {
    expect(NOTE_TYPES).toEqual([
      "care", "billing_general", "billing_collections", "administrative", "internal",
    ]);
  });

  it("caregiver: care only", () => {
    expect(canAccessNoteType("caregiver", "care")).toBe(true);
    for (const t of NOTE_TYPES.filter(t => t !== "care")) {
      expect(canAccessNoteType("caregiver", t)).toBe(false);
    }
  });

  it("placement_agent: all five types (owner decision 2026-11-12)", () => {
    for (const t of NOTE_TYPES) expect(canAccessNoteType("placement_agent", t)).toBe(true);
  });

  it("compliance_manager (Team Lead): all five types, read and write (owner decision 2026-12-10)", () => {
    for (const t of NOTE_TYPES) {
      expect(canAccessNoteType("compliance_manager", t, "read")).toBe(true);
      expect(canAccessNoteType("compliance_manager", t, "write")).toBe(true);
    }
    // The grant is view + add. It is NOT a delete grant: that lives in
    // notesAccess.js and is asserted there.
    expect(NOTE_TYPE_MATRIX.compliance_manager).toEqual(NOTE_TYPES);
  });

  it("it_department: no note access (not in matrix)", () => {
    for (const t of NOTE_TYPES) expect(canAccessNoteType("it_department", t)).toBe(false);
  });

  it("full-access roles: all five types, read and write", () => {
    for (const role of FULL_ACCESS) {
      for (const t of NOTE_TYPES) {
        expect(canAccessNoteType(role, t, "read")).toBe(true);
        expect(canAccessNoteType(role, t, "write")).toBe(true);
      }
    }
  });

  it("unknown / null / undefined role: no access", () => {
    for (const t of NOTE_TYPES) {
      expect(canAccessNoteType("nonsense_role", t)).toBe(false);
      expect(canAccessNoteType(null, t)).toBe(false);
      expect(canAccessNoteType(undefined, t)).toBe(false);
    }
  });

  it("read and write produce identical results for every role × type", () => {
    for (const role of ALL_ROLES) {
      for (const t of NOTE_TYPES) {
        expect(canAccessNoteType(role, t, "read")).toBe(canAccessNoteType(role, t, "write"));
      }
    }
  });

  it("matrix does not leak unexpected note types", () => {
    for (const allowed of Object.values(NOTE_TYPE_MATRIX)) {
      for (const t of allowed) expect(NOTE_TYPES).toContain(t);
    }
  });
});
