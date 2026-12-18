import { describe, it, expect } from "vitest";
import {
  buildCheckFacilityOptions, facilitySelectValue, lineMissingFacility, facilityIdToStore,
} from "@/lib/checkRegisterFacilities";
import { buildCompanyLevelChecker, COMPANY_LEVEL_VALUE } from "@/lib/companyLevelCoding";

const llcs = [
  { id: "u1", llc_id: "LLC-0001", name: "Sacramento Senior Care LLC", status: "active", company_level_coding_only: true },
  { id: "u2", llc_id: "LLC-0002", name: "Normal LLC", status: "active" },
  { id: "u3", llc_id: "LLC-0003", name: "Placement LLC", status: "active" },
];
const facilities = [
  { id: "f1", llc_id: "LLC-0001", name: "Bed Lease Home" },
  { id: "f2", llc_id: "LLC-0002", name: "Zed Home" },
  { id: "f3", llc_id: "LLC-0002", name: "Alpha Home" },
];
const chk = buildCompanyLevelChecker(llcs, facilities);

describe("check register facility options", () => {
  it("flagged LLC lists no homes and offers the company option", () => {
    expect(chk.isCompanyLevel("LLC-0001")).toBe(true);
    expect(buildCheckFacilityOptions(facilities, "LLC-0001", true)).toEqual([]);
    expect(facilitySelectValue("", true)).toBe(COMPANY_LEVEL_VALUE);
    expect(facilityIdToStore("")).toBeNull();
  });
  it("zero-home active LLC is company level", () => {
    expect(chk.isCompanyLevel("LLC-0003")).toBe(true);
    expect(lineMissingFacility({ facility_id: "" }, true)).toBe(false);
  });
  it("normal LLC lists only its homes, sorted, and requires one", () => {
    expect(chk.isCompanyLevel("LLC-0002")).toBe(false);
    expect(buildCheckFacilityOptions(facilities, "LLC-0002", false).map(f => f.id)).toEqual(["f3", "f2"]);
    expect(lineMissingFacility({ facility_id: "" }, false)).toBe(true);
    expect(lineMissingFacility({ facility_id: "f2" }, false)).toBe(false);
    expect(facilitySelectValue("", false)).toBe("");
  });
  it("no bank account yet offers nothing", () => {
    expect(buildCheckFacilityOptions(facilities, "", false)).toEqual([]);
  });
  it("a legacy blank-facility check on a flagged LLC is not forced to pick", () => {
    expect(lineMissingFacility({ facility_id: "" }, chk.isCompanyLevel("LLC-0001"))).toBe(false);
  });
});
