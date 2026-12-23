import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isOfficeFacility, officeTabIds, OFFICE_TAB_IDS } from "@/lib/officeFacility";
import { NON_OPERATING_FACILITY_TYPES, getOperatingFacilities } from "@/lib/facilityPicker";
import { NON_LICENSED_FACILITY_TYPES } from "@/lib/reportScope";
import { isCareHomeFacility } from "@/lib/myHomesNav";

describe("company office facilities", () => {
  it("an office is not a care home and not an operating home", () => {
    const office = { id: "o", name: "Office", facility_type: "office", status: "active" };
    expect(isOfficeFacility(office)).toBe(true);
    expect(isOfficeFacility({ facility_type: "main" })).toBe(false);
    expect(isCareHomeFacility(office)).toBe(false);
    expect(NON_OPERATING_FACILITY_TYPES).toContain("office");
    expect(NON_LICENSED_FACILITY_TYPES).toContain("office");
    expect(getOperatingFacilities([office, { id: "m", name: "Home", facility_type: "main", status: "active" }]).map((f) => f.id)).toEqual(["m"]);
  });
  it("narrows tabs to the office set and never adds one", () => {
    expect(officeTabIds(["overview", "residents", "operations", "documents", "company-filings", "staff"])).toEqual(["operations", "documents", "company-filings"]);
    expect(officeTabIds(["overview"])).toEqual([]);
    expect(OFFICE_TAB_IDS).not.toContain("residents");
  });
  it("migration only inserts the two offices, guarded, with no secrets", () => {
    const dir = path.resolve(__dirname, "../../../supabase/migrations");
    const f = fs.readdirSync(dir).find((n) => n.endsWith("_company_office_facilities.sql"));
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    expect(sql).toMatch(/not exists/i);
    expect(sql).not.toMatch(/\b(drop|delete|truncate|alter)\b\s/i);
    expect(sql).not.toMatch(/password|account #|xfinity/i);
  });
});
