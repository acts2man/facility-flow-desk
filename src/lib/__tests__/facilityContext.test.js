import { describe, it, expect, vi, beforeEach } from "vitest";

// FacilityContext.jsx pulls in @/api/base44Client (which runs an import-time SDK
// probe → ECONNREFUSED noise) and the AuthContext chain, which read
// window/localStorage at module load. Install a minimal stub BEFORE imports
// (vi.hoisted runs first) and mock base44Client + app-params so the module
// imports headlessly and cleanly. We exercise the exported PURE helpers, which
// carry all the seeding / persistence / eviction logic.
vi.hoisted(() => {
  const win = {
    location: { href: "http://localhost/", search: "", pathname: "/", assign() {}, replace() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    atob: globalThis.atob,
    btoa: globalThis.btoa,
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {} }) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
});

vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" },
}));

// Mock the Supabase-backed client so importing FacilityContext never fires the
// real SDK network probe.
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { Facility: { list: () => Promise.resolve([]) } } },
}));

import {
  resolveMyFacilities,
  pickInitialFacilityId,
  evictActiveFacilityId,
  isActiveFacility,
  readStoredFacilityId,
  writeStoredFacilityId,
  ACTIVE_FACILITY_STORAGE_KEY,
} from "@/lib/FacilityContext";

// These fixtures exercise the SCOPE + active-status logic, which is orthogonal
// to the care-home type filter — so they are all facility_type 'main' (care
// homes). The facility_type filter itself is covered by its own describe block.
const FACILITIES = [
  { id: "f1", name: "Home One", status: "active", facility_type: "main" },
  { id: "f2", name: "Home Two", status: "active", facility_type: "main" },
  { id: "f3", name: "Home Three", status: "inactive", facility_type: "main" },
  { id: "f4", name: "Home Four", facility_type: "main" }, // no status → treated active
];

// Simple in-memory Storage double for persistence tests.
function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

describe("resolveMyFacilities — home set from access scope", () => {
  it("null scope (unrestricted, e.g. home_director) → all ACTIVE facilities", () => {
    const result = resolveMyFacilities(FACILITIES, null);
    expect(result.map((f) => f.id)).toEqual(["f1", "f2", "f4"]); // f3 inactive excluded
  });

  it("array scope (home_admin) → only those ids, regardless of active flag", () => {
    const result = resolveMyFacilities(FACILITIES, ["f2", "f3"]);
    expect(result.map((f) => f.id)).toEqual(["f2", "f3"]);
  });

  it("empty array scope → no homes", () => {
    expect(resolveMyFacilities(FACILITIES, [])).toEqual([]);
  });

  it("non-array facilities → empty", () => {
    expect(resolveMyFacilities(undefined, null)).toEqual([]);
  });

  it("isActiveFacility treats a missing status as active", () => {
    expect(isActiveFacility({ id: "x" })).toBe(true);
    expect(isActiveFacility({ id: "x", status: "active" })).toBe(true);
    expect(isActiveFacility({ id: "x", status: "inactive" })).toBe(false);
  });
});

describe("resolveMyFacilities — CARE HOMES ONLY (facility_type === 'main')", () => {
  // All three active facility_type values in the system.
  const TYPED = [
    { id: "m1", name: "Main One",   status: "active", facility_type: "main" },
    { id: "m2", name: "Main Two",   status: "active", facility_type: "main" },
    { id: "bl1", name: "Bed Lease", status: "active", facility_type: "bed_lease" },
    { id: "rb1", name: "Room & Board", status: "active", facility_type: "room_and_board" },
  ];

  it("null scope → only 'main' facilities (bed_lease AND room_and_board dropped)", () => {
    const result = resolveMyFacilities(TYPED, null);
    expect(result.map((f) => f.id)).toEqual(["m1", "m2"]);
  });

  it("array scope → non-main excluded even when their ids are in the allowed set", () => {
    const result = resolveMyFacilities(TYPED, ["m1", "bl1", "rb1"]);
    expect(result.map((f) => f.id)).toEqual(["m1"]);
  });

  it("a facility with no facility_type is NOT a care home (excluded)", () => {
    const result = resolveMyFacilities([{ id: "x", status: "active" }], null);
    expect(result.map((f) => f.id)).toEqual([]);
  });
});

describe("pickInitialFacilityId — seeding (never auto-picks facilities[0])", () => {
  const allowed = new Set(["f1", "f2", "f4"]);

  it("prefers a valid URL facility_id over storage", () => {
    expect(pickInitialFacilityId({ urlFacilityId: "f2", storedFacilityId: "f1", allowedIds: allowed })).toBe("f2");
  });

  it("falls back to stored id when URL is absent and stored is in scope", () => {
    expect(pickInitialFacilityId({ urlFacilityId: null, storedFacilityId: "f1", allowedIds: allowed })).toBe("f1");
  });

  it("ignores a URL id outside the allowed set", () => {
    expect(pickInitialFacilityId({ urlFacilityId: "f3", storedFacilityId: "f1", allowedIds: allowed })).toBe("f1");
  });

  it("ignores a stored id outside the allowed set", () => {
    expect(pickInitialFacilityId({ urlFacilityId: null, storedFacilityId: "f3", allowedIds: allowed })).toBe(null);
  });

  it("returns null (no selection) when neither is present — no silent auto-pick", () => {
    expect(pickInitialFacilityId({ urlFacilityId: null, storedFacilityId: null, allowedIds: allowed })).toBe(null);
  });

  it("accepts an array for allowedIds too", () => {
    expect(pickInitialFacilityId({ urlFacilityId: "f2", storedFacilityId: null, allowedIds: ["f1", "f2"] })).toBe("f2");
  });
});

describe("evictActiveFacilityId — drop a now-invalid selection", () => {
  it("keeps the id when still in the allowed set", () => {
    expect(evictActiveFacilityId("f2", ["f1", "f2"])).toBe("f2");
  });

  it("clears the id when it left the allowed set (scope revoked / deactivated)", () => {
    expect(evictActiveFacilityId("f2", ["f1"])).toBe(null);
  });

  it("clears against an empty allowed set", () => {
    expect(evictActiveFacilityId("f2", [])).toBe(null);
  });

  it("null active id stays null", () => {
    expect(evictActiveFacilityId(null, ["f1"])).toBe(null);
  });

  it("evicts a bed_lease AND a room_and_board id (My Homes lists 'main' only)", () => {
    // The provider derives its allowed set from resolveMyFacilities, which now
    // keeps only facility_type === 'main'. A stored/URL id for a bed_lease OR a
    // room_and_board facility therefore falls outside the set and must be
    // cleared; a 'main' care-home id in the set survives.
    const TYPED = [
      { id: "m1", status: "active", facility_type: "main" },
      { id: "bl1", status: "active", facility_type: "bed_lease" },
      { id: "rb1", status: "active", facility_type: "room_and_board" },
    ];
    const allowedIds = resolveMyFacilities(TYPED, null).map((f) => f.id); // ["m1"]
    expect(evictActiveFacilityId("bl1", allowedIds)).toBe(null);
    expect(evictActiveFacilityId("rb1", allowedIds)).toBe(null);
    expect(evictActiveFacilityId("m1", allowedIds)).toBe("m1");
  });
});

describe("persistence — sessionStorage read/write helpers", () => {
  let storage;
  beforeEach(() => {
    storage = makeStorage();
  });

  it("writes the active id under the canonical key", () => {
    writeStoredFacilityId(storage, "f2");
    expect(storage.getItem(ACTIVE_FACILITY_STORAGE_KEY)).toBe("f2");
  });

  it("round-trips through readStoredFacilityId", () => {
    writeStoredFacilityId(storage, "f4");
    expect(readStoredFacilityId(storage)).toBe("f4");
  });

  it("writing null/empty clears the stored id", () => {
    writeStoredFacilityId(storage, "f1");
    writeStoredFacilityId(storage, null);
    expect(readStoredFacilityId(storage)).toBe(null);
  });

  it("read tolerates a missing/broken storage object", () => {
    expect(readStoredFacilityId(null)).toBe(null);
    expect(readStoredFacilityId(undefined)).toBe(null);
  });

  it("write tolerates a throwing storage (private mode) without throwing", () => {
    const throwing = { setItem: () => { throw new Error("QuotaExceeded"); }, removeItem: () => { throw new Error("nope"); } };
    expect(() => writeStoredFacilityId(throwing, "f1")).not.toThrow();
    expect(() => writeStoredFacilityId(throwing, null)).not.toThrow();
  });
});
