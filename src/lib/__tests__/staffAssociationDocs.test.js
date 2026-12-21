import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { workerOptions, workerRequiredForType, staffFullName, staffHref } from "@/lib/staffAssociationDocs";

describe("staff association worker link", () => {
  it("requires a worker only for staff association and LIC 500", () => {
    expect(workerRequiredForType("staff_association")).toBe(true);
    expect(workerRequiredForType("lic500")).toBe(true);
    expect(workerRequiredForType("other")).toBe(false);
    expect(workerRequiredForType(null)).toBe(false);
  });
  it("lists this home's people first and skips inactive staff", () => {
    const staff = [
      { id: "1", first_name: "Zed", last_name: "A", assigned_facility_id: "f1", status: "active" },
      { id: "2", first_name: "Amy", last_name: "B", assigned_facility_id: "f2", status: "active" },
      { id: "3", first_name: "Bob", last_name: "C", care_home_assignments: ["h1"], status: "active" },
      { id: "4", first_name: "Old", last_name: "D", assigned_facility_id: "f1", status: "inactive" },
    ];
    const o = workerOptions(staff, { facilityId: "f1", careHomeId: "h1" });
    expect(o.map(x => x.value)).toEqual(["3", "1", "2"]);
    expect(o.map(x => x.group)).toEqual(["home", "home", "other"]);
  });
  it("names and links", () => {
    expect(staffFullName({ first_name: "A", last_name: "B" })).toBe("A B");
    expect(staffHref("x")).toBe("/staff/x");
    expect(staffHref(null)).toBeNull();
  });
  it("migration is nullable, additive and guarded", () => {
    const dir = "supabase/migrations";
    const f = fs.readdirSync(dir).find(n => n.includes("facility_document_staff_link"));
    const sql = fs.readFileSync(`${dir}/${f}`, "utf8");
    expect(sql).toMatch(/add column if not exists staff_id uuid references public\.staff\(id\) on delete set null/);
    expect(sql).toMatch(/having count\(\*\) = 1/);
    expect(sql).not.toMatch(/drop |delete from|truncate/i);
  });
});
