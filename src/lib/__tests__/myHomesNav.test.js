import { describe, it, expect } from "vitest";
import {
  insertMyHomesGroup,
  activeCareHomeFacilityId,
  filterFacilitiesByName,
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
