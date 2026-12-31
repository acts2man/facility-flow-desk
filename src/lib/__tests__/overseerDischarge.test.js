import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  overseerCanDischarge, overseerDischargeBlocker, overseerDischargeMinDate, OVERSEER_DISCHARGE_MAX_DAYS_BACK,
  OVERSEER_DISCHARGE_REASON_VALUES, moveOutFormsForStay,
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
    expect(overseerDischargeBlocker({ ...good, type: "x" }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/reason/);
    expect(overseerDischargeBlocker({ ...good, reason: " ab " }, today, null, DISCHARGE_TYPE_VALUES)).toMatch(/note/);
  });
  it("self-discharge needs the signed form; left without signing needs a 20-character note", () => {
    const sd = { ...good, type: "self_discharge" };
    expect(overseerDischargeBlocker(sd, today, null)).toMatch(/move-out form/);
    expect(overseerDischargeBlocker({ ...sd, formDocId: "d1" }, today, null)).toBeNull();
    expect(overseerDischargeBlocker({ ...sd, formFile: { name: "f.pdf" } }, today, null)).toBeNull();
    const lw = { ...good, type: "left_without_signing", reason: "left at night" };
    expect(overseerDischargeBlocker(lw, today, null)).toMatch(/20 characters/);
    expect(overseerDischargeBlocker({ ...lw, reason: "Left at 9 pm with family, refused to sign" }, today, null)).toBeNull();
  });
  it("only offers move-out forms from this stay", () => {
    const docs = [
      { id: "a", document_type: "move_out_form", file_url: "u", created_at: "2026-10-01T10:00:00Z" },
      { id: "b", document_type: "move_out_form", file_url: "u", created_at: "2026-12-20T10:00:00Z" },
      { id: "c", document_type: "lic_601", file_url: "u", created_at: "2026-12-21T10:00:00Z" },
    ];
    expect(moveOutFormsForStay(docs, "2026-11-01").map(d => d.id)).toEqual(["b"]);
  });
  it("min date is the later of 31 days back and the placement start", () => {
    expect(overseerDischargeMinDate(today, null)).toBe("2026-11-29");
    expect(overseerDischargeMinDate(today, "2026-12-15")).toBe("2026-12-15");
  });
  it("migration uses the same 31-day limit, note lengths and the same reason list", () => {
    expect(MIG).toContain(`v_today - ${OVERSEER_DISCHARGE_MAX_DAYS_BACK}`);
    expect(MIG).toContain("length(v_reason) < 5");
    expect(MIG).toContain("v_type = 'left_without_signing' and length(v_reason) < 20");
    const m = MIG.match(/v_type not in \(([^)]*)\)/);
    const sqlTypes = m[1].split(",").map(s => s.trim().replace(/'/g, "")).sort();
    expect(sqlTypes).toEqual([...OVERSEER_DISCHARGE_REASON_VALUES].sort());
    // every office type is still offered to her
    for (const t of DISCHARGE_TYPE_VALUES) expect(OVERSEER_DISCHARGE_REASON_VALUES).toContain(t);
  });
  it("self-discharge checks the form belongs to this resident and this stay, and sends no office alert", () => {
    expect(MIG).toContain("v_doc.document_type is distinct from 'move_out_form'");
    expect(MIG).toContain("v_doc.resident_id is distinct from p_resident_id");
    expect(MIG).toMatch(/v_type\s+:= 'self_discharge'/);
  });
});

describe("overseer discharge: database function safety", () => {
  it("is SECURITY DEFINER with pg_temp last, and anon / PUBLIC are revoked", () => {
    expect(MIG).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(MIG).toMatch(/revoke all on function public\.overseer_discharge_resident\(uuid, date, text, text, uuid\) from public, anon/);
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
