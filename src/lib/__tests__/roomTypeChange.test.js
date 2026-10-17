import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CHANGEABLE_ROOM_TYPES, roomTypeLabel, residentSex, contradicts, roomMismatches,
  roomChangeWarnings, canSaveRoomTypeChange,
} from "@/lib/roomType";
import { canChangeRoomType, ROOM_TYPE_CHANGE_ROLES } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261012042818_set_room_type_rpc.sql";
const sqlOnly = (s) => s.replace(/--[^\n]*/g, "");

const res = (gender, first = "Pat", last = "Doe", id = `${first}-${gender}`) => ({ id, first_name: first, last_name: last, gender });

describe("room type label", () => {
  it("plain words for every type, incl. NULL / blank", () => {
    expect(roomTypeLabel("shared_male")).toEqual({ label: "Male room", tone: "male" });
    expect(roomTypeLabel("shared_female")).toEqual({ label: "Female room", tone: "female" });
    expect(roomTypeLabel("private")).toEqual({ label: "Private room", tone: "private" });
    expect(roomTypeLabel("caregiver").label).toBe("Caregiver room");
    expect(roomTypeLabel("office").label).toBe("Office");
    for (const t of [null, undefined, "", "  ", "something_else"]) {
      expect(roomTypeLabel(t), String(t)).toEqual({ label: "Type not set", tone: "unset" });
    }
  });

  it("no symbol-only labels", () => {
    for (const t of ["shared_male", "shared_female", "private"]) {
      expect(roomTypeLabel(t).label).toMatch(/^[A-Za-z ]+$/);
    }
  });
});

describe("mismatch derivation", () => {
  it("female in shared_male = mismatch; male in shared_female = mismatch", () => {
    expect(contradicts("shared_male", "female")).toBe(true);
    expect(contradicts("shared_female", "male")).toBe(true);
    expect(roomMismatches("shared_male", [res("female"), res("male", "Al")]).map((r) => r.first_name)).toEqual(["Pat"]);
  });

  it("matching sex is never a mismatch", () => {
    expect(contradicts("shared_male", "male")).toBe(false);
    expect(contradicts("shared_female", "female")).toBe(false);
  });

  it("private never mismatches", () => {
    expect(roomMismatches("private", [res("male"), res("female"), res(null), res("other")])).toEqual([]);
  });

  it("unknown sex (NULL, blank, 'other') never mismatches", () => {
    for (const g of [null, undefined, "", "other", "Other", "unknown"]) {
      expect(residentSex({ gender: g }), String(g)).toBe(null);
      expect(roomMismatches("shared_male", [res(g)]), String(g)).toEqual([]);
      expect(roomMismatches("shared_female", [res(g)]), String(g)).toEqual([]);
    }
  });

  it("caregiver / office / NULL room types never mismatch", () => {
    for (const t of ["caregiver", "office", null, ""]) {
      expect(roomMismatches(t, [res("male"), res("female")]), String(t)).toEqual([]);
    }
  });

  it("warning list shows every resident by name and sex; unknown sex says 'sex not recorded'", () => {
    const rows = roomChangeWarnings("shared_male", [res("female", "Ann", "Lee"), res(null, "Bo", "Ray"), res("male", "Cy", "Fox")]);
    expect(rows).toEqual([
      { id: "Ann-female", name: "Ann Lee", sexLabel: "female", contradicts: true },
      { id: "Bo-null", name: "Bo Ray", sexLabel: "sex not recorded", contradicts: false },
      { id: "Cy-male", name: "Cy Fox", sexLabel: "male", contradicts: false },
    ]);
  });
});

describe("Change type button gate", () => {
  const ALLOWED = ["resident_services_coordinator", "executive_director", "app_manager", "office_manager"];
  const REFUSED = ["caregiver", "accounting_manager", "home_director", "home_admin", "compliance_manager",
    "placement_agent", "it_department", null, undefined, ""];

  it("shown only for the four roles", () => {
    for (const r of ALLOWED) expect(canChangeRoomType(r), r).toBe(true);
    for (const r of REFUSED) expect(canChangeRoomType(r), String(r)).toBe(false);
  });

  it("client list matches public.can_change_room_type()'s array", () => {
    const sql = sqlOnly(read(MIGRATION));
    const fn = sql.match(/function public\.can_change_room_type\(\)[\s\S]*?\$\$;/)[0];
    const arr = fn.match(/array\[([\s\S]*?)\]/)[1];
    const roles = [...arr.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(roles).toEqual([...ROOM_TYPE_CHANGE_ROLES].sort());
    // Primary role only: additional_roles must not widen the gate.
    expect(fn).not.toMatch(/additional_roles|_has_functional_role/);
  });

  it("the tracker renders the button and dialog only behind canChangeRoomType()", () => {
    const src = read("src/pages/Occupancy.jsx");
    expect(src).toMatch(/const canChangeType = canChangeRoomType\(functionalRole\);/);
    expect(src).toMatch(/\{canChange && \(\s*<button/);
    expect(src).toMatch(/\{canChangeType && \(\s*<ChangeRoomTypeDialog/);
  });

  it("the dialog writes only through set_room_type (no direct room update)", () => {
    const dialog = read("src/components/vacancy/ChangeRoomTypeDialog.jsx");
    const data = read("src/lib/roomTypeData.js");
    expect(dialog).not.toMatch(/Room\.update|from\("room"\)/);
    expect(data).toMatch(/supabase\.rpc\("set_room_type"/);
    expect(data).not.toMatch(/from\("room"\)/);
  });
});

describe("change dialog save rules", () => {
  const base = { currentType: "shared_female", newType: "shared_male", reason: "swap", hasContradiction: false, acknowledged: false };

  it("contradiction requires BOTH the checkbox and a typed reason", () => {
    expect(canSaveRoomTypeChange({ ...base, hasContradiction: true, acknowledged: false, reason: "swap" })).toBe(false);
    expect(canSaveRoomTypeChange({ ...base, hasContradiction: true, acknowledged: true, reason: "" })).toBe(false);
    expect(canSaveRoomTypeChange({ ...base, hasContradiction: true, acknowledged: true, reason: "   " })).toBe(false);
    expect(canSaveRoomTypeChange({ ...base, hasContradiction: true, acknowledged: true, reason: "swap" })).toBe(true);
  });

  it("a reason is always required", () => {
    expect(canSaveRoomTypeChange({ ...base, reason: "" })).toBe(false);
    expect(canSaveRoomTypeChange(base)).toBe(true);
  });

  it("only private / shared_male / shared_female, and never the current type", () => {
    expect([...CHANGEABLE_ROOM_TYPES].sort()).toEqual(["private", "shared_female", "shared_male"]);
    for (const t of ["caregiver", "office", "", null]) {
      expect(canSaveRoomTypeChange({ ...base, newType: t }), String(t)).toBe(false);
    }
    expect(canSaveRoomTypeChange({ ...base, newType: "shared_female" })).toBe(false);
    expect(canSaveRoomTypeChange({ ...base, currentType: null, newType: "private" })).toBe(true);
  });

  it("the dialog wires the checkbox and reason into canSaveRoomTypeChange", () => {
    const dialog = read("src/components/vacancy/ChangeRoomTypeDialog.jsx");
    expect(dialog).toMatch(/canSaveRoomTypeChange\(\{ currentType, newType, reason, hasContradiction, acknowledged \}\)/);
    expect(dialog).toMatch(/disabled=\{!canSave \|\| mutation\.isPending\}/);
    expect(dialog).toMatch(/<Checkbox/);
  });
});

describe("set_room_type() migration", () => {
  const sql = sqlOnly(read(MIGRATION));

  it("refuses with 42501 before anything else, and only allows the three types", () => {
    const body = sql.match(/function public\.set_room_type\([\s\S]*?\$\$;/)[0];
    const gate = body.indexOf("errcode = '42501'");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(body.indexOf("update public.room"));
    expect(body).toMatch(/p_new_type not in \('private', 'shared_male', 'shared_female'\)/);
  });

  it("mismatch uses active assignments -> bed -> room, not bed.status", () => {
    const body = sql.match(/function public\.set_room_type\([\s\S]*?\$\$;/)[0];
    expect(body).toMatch(/a\.status = 'active'/);
    expect(body).toMatch(/b\.room_id = v_room\.id/);
    expect(body).not.toMatch(/b\.status|assigned_facility_id/);
  });

  it("writes one audit_log row and grants execute to authenticated only", () => {
    expect(sql.match(/insert into public\.audit_log/g)).toHaveLength(1);
    expect(sql).toMatch(/revoke all on function public\.set_room_type\(uuid, text, text, boolean\) from public, anon;/);
    expect(sql).toMatch(/grant execute on function public\.set_room_type\(uuid, text, text, boolean\) to authenticated;/);
  });

  it("does not touch room's RLS policy", () => {
    expect(sql).not.toMatch(/policy|enable row level security/i);
  });
});
