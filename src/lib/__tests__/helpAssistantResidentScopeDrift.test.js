// The AI Help Desk assistant (edge function ai-help-assistant) applies the app's existing home rule on the server.
// This is the drift alarm: the server copy in supabase/functions/_shared/helpAssistantResidentScope.ts must answer
// exactly as the client helpers it restates (limitedResidentView.js, residentStatus.js, facilityAccess.js / permissions.js,
// AuthContext's role aliases) for every role, status and placement shape.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { FACILITY_SCOPED_ROLES, canAccess } from "@/lib/permissions";
import { RESIDENT_STATUSES, isInactiveResident as clientInactive } from "@/lib/residentStatus";
import {
  residentHomeId as clientHomeId, limitedResidentAccess as clientAccess, LIMITED_DENIED_TEXT,
} from "@/lib/limitedResidentView";
import {
  HOME_LIMITED_ROLES, FORMER_RESIDENT_ROLES, RESIDENT_BLOCKED_ROLES, LEGACY_ROLE_ALIASES, normalizeRole, resolveResidentScope,
  residentHomeId as serverHomeId, limitedResidentAccess as serverAccess, isInactiveResident as serverInactive, DENIED_TEXT,
} from "../../../supabase/functions/_shared/helpAssistantResidentScope.ts";

const ROLES = ["caregiver", "care_home_staff", "care_home_admin", "home_admin", "home_director", "care_home_director", "executive_director",
  "office_manager", "compliance_manager", "app_manager", "accounting_manager", "resident_services_coordinator", "placement_agent", "it_department", "made_up_role"];

describe("who is home-limited", () => {
  it("the server's legacy-name aliases are the ones AuthContext applies", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/AuthContext.jsx"), "utf8");
    const block = /const LEGACY_ROLE_ALIASES = \{([\s\S]*?)\};/.exec(src)[1];
    const clientMap = Object.fromEntries([...block.matchAll(/(\w+):\s*'(\w+)'/g)].map((m) => [m[1], m[2]]));
    expect(LEGACY_ROLE_ALIASES).toEqual(clientMap);
  });
  it("isFacilityScoped still has the body restated above", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/facilityAccess.js"), "utf8");
    expect(src).toMatch(/export function isFacilityScoped\(functionalRole, platformRole\) \{\s*if \(platformRole === "admin"\) return false;\s*return FACILITY_SCOPED_ROLES\.has\(functionalRole\);\s*\}/);
  });
  it("home-limited = FACILITY_SCOPED_ROLES, for every role name and for platform admin / non-admin", () => {
    for (const r of ROLES) for (const platform of ["user", "admin"]) {
      // facilityAccess.js's isFacilityScoped (it imports React, so it is restated here and pinned to the source below)
      const clientScoped = platform === "admin" ? false : FACILITY_SCOPED_ROLES.has(normalizeRole(r));
      const server = resolveResidentScope({ profile: { role: platform, is_admin: false }, assignments: [{ assigned_role: r }] });
      expect([r, platform, server.kind === "home_limited"]).toEqual([r, platform, clientScoped]);
    }
    expect([...HOME_LIMITED_ROLES].sort()).toEqual([...new Set([...FACILITY_SCOPED_ROLES].map(normalizeRole))].sort());
  });
});

describe("the resident's home and who may see them", () => {
  const beds = { b1: { room_id: "r1" }, b2: { room_id: "r2" }, b3: { room_id: "r3" } };
  const rooms = { r1: { facility_id: "F1" }, r2: { facility_id: "F2" }, r3: {} };
  const sets = [
    [], [{ bed_id: "b1", status: "active", start_date: "2026-01-01" }],
    [{ bed_id: "b1", status: "completed", start_date: "2025-01-01" }, { bed_id: "b2", status: "active", start_date: "2025-12-01" }],
    [{ bed_id: "b1", status: "completed", start_date: "2024-01-01" }, { bed_id: "b2", status: "completed", start_date: "2025-01-01" }],
    [{ bed_id: "b3", status: "active" }], [{ bed_id: "nope", status: "active" }], [{ bed_id: null, status: "active" }],
    [{ bed_id: "b1", status: "completed" }, { bed_id: "b2", status: "completed" }],
  ];
  it("residentHomeId answers the same", () => {
    for (const a of sets) expect(serverHomeId(a, beds, rooms)).toBe(clientHomeId(a, beds, rooms));
  });
  it("isInactiveResident answers the same for every status, and for junk", () => {
    for (const s of [...RESIDENT_STATUSES.map((x) => x.value), undefined, null, "", "made_up"]) expect([s, serverInactive(s)]).toEqual([s, clientInactive(s)]);
  });
  it("limitedResidentAccess answers the same for every role x status x home x allowed-set", () => {
    const homes = [null, "F1", "F2"], allowedSets = [null, [], ["F1"], ["F1", "F2"]];
    for (const role of ["caregiver", "home_admin"]) for (const status of [...RESIDENT_STATUSES.map((x) => x.value), undefined]) for (const homeId of homes) for (const allowed of allowedSets) {
      const c = clientAccess({ functionalRole: role, resident: { status }, homeId, allowedFacilityIds: allowed });
      const s = serverAccess({ role, residentStatus: status, homeId, allowedFacilityIds: allowed });
      expect([role, status, homeId, allowed, s]).toEqual([role, status, homeId, allowed, c]);
    }
  });
  it("who may see former residents is the client's list, after normalization", () => {
    for (const role of ["caregiver", "care_home_staff", "care_home_admin", "home_admin"]) {
      const c = clientAccess({ functionalRole: role, resident: { status: "discharged" }, homeId: "F1", allowedFacilityIds: ["F1"] }).ok;
      expect([role, FORMER_RESIDENT_ROLES.has(normalizeRole(role))]).toEqual([role, c]);
    }
  });
  it("the refusal wording is the app's wording", () => {
    for (const k of ["other_home", "former_resident", "no_home"]) expect(DENIED_TEXT[k]).toBe(LIMITED_DENIED_TEXT[k]);
  });
});

describe("the IT block in the assistant", () => {
  it("is the assistant only: the app already gives the IT seat no resident screen, and this test pins that so the block is not a new screen rule", () => {
    for (const role of RESIDENT_BLOCKED_ROLES) {
      for (const p of ["/residents", "/residents/:id"]) expect([role, p, canAccess(role, "user", p, [], [])]).toEqual([role, p, false]);
      // and IT keeps the screens it has today (nothing about them is changed by this PR)
      for (const p of ["/system-health", "/communications", "/security-dashboard"]) expect([role, p, canAccess(role, "user", p, [], [])]).toEqual([role, p, true]);
    }
  });
  it("Home Director is deliberately NOT blocked", () => {
    expect(RESIDENT_BLOCKED_ROLES.has("home_director")).toBe(false);
    expect(RESIDENT_BLOCKED_ROLES.has("care_home_director")).toBe(false);
  });
});
