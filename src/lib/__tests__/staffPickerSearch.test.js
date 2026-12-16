import { describe, it, expect } from "vitest";
import {
  prepareStaffOptions, filterStaffOptions, normalizeForSearch, akaNamesOf,
} from "@/lib/staffPickerSearch";

const STAFF = [
  { id: "a", first_name: "Maria", last_name: "Lopez", status: "active", role: "caregiver" },
  { id: "b", first_name: "Marcus", last_name: "Zane", status: "inactive", role: "caregiver" },
  { id: "c", first_name: "Tamara", last_name: "Ali", status: "active" },
  { id: "d", first_name: "Masau", last_name: "Magitilailai", status: "inactive", aka_names: ["Masi"] },
  { id: "e", first_name: "José", last_name: "Ñuñez", status: "active", aka_names: "Joe, Pepe" },
];

describe("staff picker rules (owner decisions 2026-11-23)", () => {
  it("lists inactive people, after every active one, and tags them", () => {
    const o = prepareStaffOptions(STAFF);
    expect(o.map((x) => x.id)).toEqual(["c", "a", "e", "d", "b"]);
    expect(o.filter((x) => x.inactive).map((x) => x.id)).toEqual(["d", "b"]);
  });

  it("matches any part of a name, ignoring case", () => {
    const hits = filterStaffOptions(prepareStaffOptions(STAFF), "mar").map((x) => x.id);
    expect(hits.sort()).toEqual(["a", "b", "c"]);
  });

  it("matches aka names, accents and extra spaces", () => {
    const o = prepareStaffOptions(STAFF);
    expect(filterStaffOptions(o, "masi").map((x) => x.id)).toEqual(["d"]);
    expect(filterStaffOptions(o, "NUNEZ").map((x) => x.id)).toEqual(["e"]);
    expect(filterStaffOptions(o, "  maria   lopez ").map((x) => x.id)).toEqual(["a"]);
    expect(filterStaffOptions(o, "pepe").map((x) => x.id)).toEqual(["e"]);
  });

  it("an inactive person can be found by typing", () => {
    expect(filterStaffOptions(prepareStaffOptions(STAFF), "magiti")[0]).toMatchObject({ id: "d", inactive: true });
  });

  it("empty text keeps everyone; no match keeps no one", () => {
    const o = prepareStaffOptions(STAFF);
    expect(filterStaffOptions(o, "").length).toBe(5);
    expect(filterStaffOptions(o, "zzz")).toEqual([]);
  });

  it("parses aka_names in every stored shape", () => {
    expect(akaNamesOf({ aka_names: '["A","B"]' })).toEqual(["A", "B"]);
    expect(akaNamesOf({ aka_names: "A; B" })).toEqual(["A", "B"]);
    expect(akaNamesOf({})).toEqual([]);
    expect(normalizeForSearch(" É  x ")).toBe("e x");
  });
});
