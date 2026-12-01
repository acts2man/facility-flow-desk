import { describe, it, expect } from "vitest";
import {
  insertMyHomesGroup,
  activeCareHomeFacilityId,
  filterFacilitiesByName,
  canSeeMyHomes,
  isCareHomeFacility,
  MY_HOMES_ROLES,
  CARE_HOME_FACILITY_TYPES,
  MY_HOMES_LABEL,
} from "@/lib/myHomesNav";

const SENTINEL = { label: MY_HOMES_LABEL, __myHomes: true, items: [] };

describe("insertMyHomesGroup — placement directly under Facilities", () => {
  it("inserts right after the Facilities group when present", () => {
    const groups = [
      { label: null, items: [] },
      { label: "Residents", items: [] },
      { label: "Facilities", items: [] },
      { label: "Workforce", items: [] },
    ];
    const out = insertMyHomesGroup(groups, SENTINEL);
    expect(out.map((g) => g.label)).toEqual([null, "Residents", "Facilities", MY_HOMES_LABEL, "Workforce"]);
  });

  it("inserts at the Facilities ordinal slot even when no Facilities group exists", () => {
    // home_admin without the Facilities nav item — My Homes still lands between
    // Residents and Workforce (Facilities' canonical slot).
    const groups = [
      { label: null, items: [] },
      { label: "Residents", items: [] },
      { label: "Workforce", items: [] },
    ];
    const out = insertMyHomesGroup(groups, SENTINEL);
    expect(out.map((g) => g.label)).toEqual([null, "Residents", MY_HOMES_LABEL, "Workforce"]);
  });

  it("skips non-GROUP_ORDER groups (e.g. injected Security) when scanning", () => {
    const groups = [
      { label: null, items: [] },
      { label: "Facilities", items: [] },
      { label: "Security", items: [] }, // not in GROUP_ORDER
    ];
    const out = insertMyHomesGroup(groups, SENTINEL);
    // Appended after Facilities; Security is skipped and stays last.
    expect(out.map((g) => g.label)).toEqual([null, "Facilities", MY_HOMES_LABEL, "Security"]);
  });

  it("does not mutate the input array", () => {
    const groups = [{ label: "Facilities", items: [] }];
    const copy = [...groups];
    insertMyHomesGroup(groups, SENTINEL);
    expect(groups).toEqual(copy);
  });
});

describe("isCareHomeFacility — care homes only (facility_type === 'main')", () => {
  it("keeps 'main'", () => {
    expect(isCareHomeFacility({ facility_type: "main" })).toBe(true);
  });

  it("excludes bed_lease", () => {
    expect(isCareHomeFacility({ facility_type: "bed_lease" })).toBe(false);
  });

  it("excludes room_and_board (the Dorothy Hisatake record)", () => {
    expect(isCareHomeFacility({ facility_type: "room_and_board" })).toBe(false);
  });

  it("excludes a facility with no facility_type (positive allow-list, so undefined/null are not 'main')", () => {
    expect(isCareHomeFacility({})).toBe(false);
    expect(isCareHomeFacility({ facility_type: null })).toBe(false);
  });

  it("CARE_HOME_FACILITY_TYPES is exactly {main}", () => {
    expect([...CARE_HOME_FACILITY_TYPES]).toEqual(["main"]);
  });
});

describe("canSeeMyHomes — role gate (home_admin / home_director / compliance_manager)", () => {
  it("renders the switcher for home_admin", () => {
    expect(canSeeMyHomes("home_admin")).toBe(true);
  });

  it("renders the switcher for home_director", () => {
    expect(canSeeMyHomes("home_director")).toBe(true);
  });

  it("renders the switcher for compliance_manager (the 'Team Lead' seat)", () => {
    expect(canSeeMyHomes("compliance_manager")).toBe(true);
  });

  it("does NOT render for app_manager (unrestricted → would otherwise get all homes)", () => {
    expect(canSeeMyHomes("app_manager")).toBe(false);
  });

  it("does NOT render for executive_director", () => {
    expect(canSeeMyHomes("executive_director")).toBe(false);
  });

  it("does NOT render for caregiver / null / unknown roles", () => {
    expect(canSeeMyHomes("caregiver")).toBe(false);
    expect(canSeeMyHomes(null)).toBe(false);
    expect(canSeeMyHomes(undefined)).toBe(false);
    expect(canSeeMyHomes("accounting_manager")).toBe(false);
  });

  it("MY_HOMES_ROLES is exactly {home_admin, home_director, compliance_manager, home_overseer}", () => {
    expect([...MY_HOMES_ROLES].sort()).toEqual(["compliance_manager", "home_admin", "home_director", "home_overseer"]);
  });
});

describe("activeCareHomeFacilityId — highlight source from the URL", () => {
  it("returns the facility_id when on /care-home", () => {
    expect(activeCareHomeFacilityId({ pathname: "/care-home", search: "?facility_id=f9" })).toBe("f9");
  });

  it("returns null off the care-home route", () => {
    expect(activeCareHomeFacilityId({ pathname: "/residents", search: "?facility_id=f9" })).toBe(null);
  });

  it("returns null when the param is absent", () => {
    expect(activeCareHomeFacilityId({ pathname: "/care-home", search: "" })).toBe(null);
  });

  it("tolerates a null location", () => {
    expect(activeCareHomeFacilityId(null)).toBe(null);
  });
});

describe("filterFacilitiesByName — search box", () => {
  const facilities = [
    { id: "a", name: "Maple House" },
    { id: "b", name: "Oak Grove" },
    { id: "c", name: "Maplewood Manor" },
  ];

  it("returns all when the query is blank", () => {
    expect(filterFacilitiesByName(facilities, "").length).toBe(3);
    expect(filterFacilitiesByName(facilities, "   ").length).toBe(3);
  });

  it("filters case-insensitively by name substring", () => {
    expect(filterFacilitiesByName(facilities, "maple").map((f) => f.id)).toEqual(["a", "c"]);
  });

  it("returns empty when nothing matches", () => {
    expect(filterFacilitiesByName(facilities, "zzz")).toEqual([]);
  });
});
