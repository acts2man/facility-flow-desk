import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  overseerCanDischarge, overseerDischargeBlocker, overseerDischargeMinDate, OVERSEER_DISCHARGE_MAX_DAYS_BACK,
} from "@/lib/overseerResident";
import { DISCHARGE_TYPE_VALUES } from "@/lib/dischargeTypes";
import { canTransferOrDischargeResident } from "@/lib/permissions";

const MIG = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20270103181700_overseer_discharge_resident.sql"), "utf8");

describe("overseer discharge: who sees the button", () => {
  const ok = { ok: true };
  const res = { id: "r", status: "active" };
  const asg = { status: "active", start_date: "2026-11-01" };
  it("shows for an overseer, active resident in her home, with a placement", () => {
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: res, activeAssignment: asg })).toBe(true);
  });
  it("hides for other roles, other homes, inactive residents, no placement", () => {
    expect(overseerCanDischarge({ functionalRole: "caregiver", access: ok, resident: res, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: { ok: false }, resident: res, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: { status: "discharged" }, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: res, activeAssignment: null })).toBe(false);
  });
  it("leaves the staff discharge rule untouched (overseer still blocked from the staff RPC path)", () => {
    expect(canTransferOrDischargeResident("home_overseer")).toBe(false);
  });
});

describe("overseer discharge: form rules match the database", () => {
  const today = "2026-12-30";
  const good = { date: "2026-12-29", type: "hospital", reason: "Went to the hospital" };
  it("accepts a valid form", () => {
    expect(overseerDischargeBlocker(good, today, "2026-11-01", DISCHARGE_TYPE_VALUES)).toBeNull();
  });
  it("refuses future, too old, before placement, bad type, short reason", () => {
    expect(overseerDischargeBlocker({ ...good, date: "2026-12-31" }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/future/);
    expect(overseerDischargeBlocker({ ...good, date: "2026-11-28" }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/31 days/);
    expect(overseerDischargeBlocker({ ...good, date: "2026-11-29" }, today, null, DISCHARGE_TYPE_VALUES)).toBeNull();
    expect(overseerDischargeBlocker({ ...good, date: "2026-12-10" }, today, "2026-12-15", DISCHARGE_TYPE_VALUES)).toMatch(/before/);
    expect(overseerDischargeBlocker({ ...good, type: "x" }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/type/);
    expect(overseerDischargeBlocker({ ...good, reason: " ab " }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/reason/);
  });
  it("min date is the later of 31 days back and the placement start", () => {
    expect(overseerDischargeMinDate(today, null)).toBe("2026-11-29");
    expect(overseerDischargeMinDate(today, "2026-12-15")).toBe("2026-12-15");
  });
  it("migration uses the same 31-day limit, 5-char reason and the same type list", () => {
    expect(MIG).toContain(`v_today - ${OVERSEER_DISCHARGE_MAX_DAYS_BACK}`);
    expect(MIG).toContain("length(v_reason) < 5");
    const m = MIG.match(/v_type not in \(([^)]*)\)/);
    const sqlTypes = m[1].split(",").map(s => s.trim().replace(/'/g, "")).sort();
    expect(sqlTypes).toEqual([...DISCHARGE_TYPE_VALUES].sort());
  });
});

describe("overseer discharge: database function safety", () => {
  it("is SECURITY DEFINER with pg_temp last, and anon / PUBLIC are revoked", () => {
    expect(MIG).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(MIG).toMatch(/revoke all on function public\.overseer_discharge_resident\(uuid, date, text, text\) from public, anon/);
  });
  it("checks the overseer role and her homes before doing anything", () => {
    const body = MIG.slice(MIG.indexOf("begin"));
    const gate = body.indexOf("overseer__is_overseer()");
    const homes = body.indexOf("overseer__current_homes()");
    const call = body.indexOf("public.discharge_resident(");
    expect(gate).toBeGreaterThan(0);
    expect(homes).toBeGreaterThan(gate);
    expect(call).toBeGreaterThan(homes);
    expect(body).not.toContain("overseer__my_homes()");
  });
  it("always bills through the discharge date", () => {
    expect(MIG).toContain("public.discharge_resident(p_resident_id, p_discharge_date, v_type, p_discharge_date, v_reason)");
  });
  it("creates no table, policy or grant beyond the one function", () => {
    expect(MIG).not.toMatch(/create (table|policy)|alter table|drop /i);
  });
});
