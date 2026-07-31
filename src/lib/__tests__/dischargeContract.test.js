import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DISCHARGE_TYPES,
  DISCHARGE_TYPE_VALUES,
  DISCHARGE_STATUSES,
  isValidDischargeType,
  isDischargeStatus,
  statusForDischargeType,
} from "@/lib/dischargeTypes";
import { LIVE_RESIDENT_STATUSES, isLiveResidentStatus, RESIDENT_STATUSES } from "@/lib/residentStatus";

const MIGRATION = path.resolve(
  process.cwd(),
  "supabase/migrations/20260731120000_atomic_discharge_resident.sql",
);

// The client lists and the RPC's own checks are two copies of the same
// contract. Drift between them is silent until a user hits it: a type the
// dropdown offers but the function rejects RAISES mid-discharge. These tests
// read the migration and assert the copies still agree.
describe("discharge contract — client list vs discharge_resident RPC", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");

  it("offers exactly the discharge types the RPC accepts", () => {
    const block = sql.match(/c_types CONSTANT text\[\] := ARRAY\[([\s\S]*?)\];/);
    expect(block, "c_types declaration not found in the migration").toBeTruthy();
    const sqlTypes = [...block[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
    expect([...sqlTypes].sort()).toEqual([...DISCHARGE_TYPE_VALUES].sort());
  });

  it("resolves status the same way the RPC does (deceased vs everything else)", () => {
    expect(sql).toMatch(/WHEN p_discharge_type = 'deceased' THEN 'deceased' ELSE 'discharged'/);
    expect(statusForDischargeType("deceased")).toBe("deceased");
    for (const t of DISCHARGE_TYPE_VALUES.filter(t => t !== "deceased")) {
      expect(statusForDischargeType(t)).toBe("discharged");
    }
  });

  it("every status the RPC can set is a real resident status", () => {
    const known = RESIDENT_STATUSES.map(s => s.value);
    expect(known).toContain("discharged");
    expect(known).toContain("deceased");
  });

  it("rejects types outside the list, including the legacy status values", () => {
    // 'discharged' / 'voluntary_left' / 'evicted' are STATUSES, never types.
    for (const notAType of ["discharged", "voluntary_left", "evicted", "", null, undefined]) {
      expect(isValidDischargeType(notAType)).toBe(false);
    }
    for (const t of DISCHARGE_TYPE_VALUES) expect(isValidDischargeType(t)).toBe(true);
  });

  it("labels every type it offers", () => {
    expect(DISCHARGE_TYPES.every(t => !!t.label)).toBe(true);
    expect(new Set(DISCHARGE_TYPE_VALUES).size).toBe(DISCHARGE_TYPE_VALUES.length);
  });

  it("treats the historical terminal statuses as discharge statuses", () => {
    for (const s of ["discharged", "deceased", "voluntary_left", "evicted"]) {
      expect(isDischargeStatus(s)).toBe(true);
    }
    expect(DISCHARGE_STATUSES).toContain("deceased");
    for (const s of ["active", "placed", "new", "hospitalized"]) {
      expect(isDischargeStatus(s)).toBe(false);
    }
  });
});

describe("LIVE_RESIDENT_STATUSES — the 'active' vs 'placed' blind spot", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");

  it("matches public.live_resident_statuses() in SQL", () => {
    const block = sql.match(/CREATE OR REPLACE FUNCTION public\.live_resident_statuses[\s\S]*?SELECT ARRAY\[([\s\S]*?)\]::text\[\]/);
    expect(block, "live_resident_statuses() not found in the migration").toBeTruthy();
    const sqlStatuses = [...block[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
    expect([...sqlStatuses].sort()).toEqual([...LIVE_RESIDENT_STATUSES].sort());
  });

  it("counts 'placed' as live — the whole point of the helper", () => {
    expect(isLiveResidentStatus("placed")).toBe(true);
    expect(isLiveResidentStatus("active")).toBe(true);
  });

  it("never counts a departed or pipeline status as live", () => {
    for (const s of ["discharged", "deceased", "archived", "new", "decision_pending", "pending_vacancy"]) {
      expect(isLiveResidentStatus(s)).toBe(false);
    }
  });
});
