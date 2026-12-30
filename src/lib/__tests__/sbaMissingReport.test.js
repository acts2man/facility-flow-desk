import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { careHomeReportRoles, CARE_HOME_REPORT_TYPES } from "@/lib/careHomeReports";
import { filterSbaRows, sortSbaRows } from "@/lib/sbaReport";

const root = path.resolve(__dirname, "../../..");
const SQL = fs.readFileSync(path.join(root, "supabase/migrations/20261231130000_sba_missing_report.sql"), "utf8");

describe("SBA missing report", () => {
  it("the screen's roles equal the SQL gate's roles", () => {
    const m = SQL.match(/array\[([^\]]*?)\/\* sba_report_roles \*\/\s*\]/s);
    expect(m).toBeTruthy();
    const sqlRoles = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect(careHomeReportRoles("sba_missing").sort()).toEqual(sqlRoles);
    expect(CARE_HOME_REPORT_TYPES.find((r) => r.id === "sba_missing").group).toBe("Resident Records");
  });
  it("the functions are read-only, locked down and set a safe search_path", () => {
    expect(SQL).toMatch(/revoke all on function public\.sba_missing_report\(\) from public, anon/);
    expect(SQL).toMatch(/revoke all on function public\.can_view_sba_report\(\) from public, anon/);
    expect(SQL).toMatch(/search_path = public, pg_temp/);
    expect(SQL).not.toMatch(/\b(insert into|update public|delete from|drop table)\b/i);
  });
  const rows = [
    { resident_id: 1, resident_name: "B Two", tier: "other_authorization", sba_count: 0, file_verdict: "none", home_number: "3", llc_name: "L1" },
    { resident_id: 2, resident_name: "A One", tier: "mc_long_term", sba_count: 0, file_verdict: "mislabeled_sba", home_number: "4", llc_name: "L1" },
    { resident_id: 3, resident_name: "C Three", tier: "not_expected", sba_count: 0, file_verdict: "none", home_number: "3", llc_name: "L2" },
    { resident_id: 4, resident_name: "D Four", tier: "mc_long_term", sba_count: 2, profile_flags: "x", may_be_out_of_date: true, home_number: "4", llc_name: "L1" },
  ];
  it("missing view excludes not-expected payers and puts MasterCare first", () => {
    const out = sortSbaRows(filterSbaRows(rows, { view: "missing" }));
    expect(out.map((r) => r.resident_id)).toEqual([2, 1]);
  });
  it("filters by flags, home and text", () => {
    expect(filterSbaRows(rows, { view: "all", flagged: true }).map((r) => r.resident_id)).toEqual([4]);
    expect(filterSbaRows(rows, { view: "all", outOfDate: true }).map((r) => r.resident_id)).toEqual([4]);
    expect(filterSbaRows(rows, { view: "all", home: "3" }).map((r) => r.resident_id)).toEqual([1, 3]);
    expect(filterSbaRows(rows, { view: "all", q: "three" }).map((r) => r.resident_id)).toEqual([3]);
    expect(filterSbaRows(rows, { view: "not_expected" }).map((r) => r.resident_id)).toEqual([3]);
  });
});

import { allowedCareHomeReports, resolveCareHomeReport } from "@/lib/careHomeReports";
describe("new seats see only this report", () => {
  it.each(["resident_services_coordinator", "accounting_manager", "office_manager"])("%s is offered only the SBA report, and a pasted link to another report falls back to it", (role) => {
    const a = { functionalRole: role };
    expect(allowedCareHomeReports(a).map((r) => r.id)).toEqual(["sba_missing"]);
    for (const id of ["overseer_accountability", "lic501_missing", "walkthrough_timing"]) expect(resolveCareHomeReport(id, a)).toBe("sba_missing");
  });
});
