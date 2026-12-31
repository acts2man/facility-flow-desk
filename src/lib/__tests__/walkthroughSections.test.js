import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { bedroomCount, itemsForHome, barState, orderSections, DEFAULT_BEDROOMS, MAX_BEDROOMS, fireExtinguisherOnFile, FIRE_EXTINGUISHER_DATE_ITEM } from "@/lib/walkthroughSections";

const room = (room_type, status = "active") => ({ room_type, status });

describe("bedroomCount", () => {
  it("counts resident bedrooms only: private and shared, not caregiver, office or inactive rooms", () => {
    expect(bedroomCount([room("shared_male"), room("shared_female"), room("private"), room("caregiver"), room("office"), room("private", "inactive")])).toBe(3);
  });
  it("is null (use the default) when the room list could not be read", () => {
    expect(bedroomCount(undefined)).toBeNull();
  });
  it("never goes past the ten bedroom bars the checklist has", () => {
    expect(bedroomCount(Array.from({ length: 14 }, () => room("private")))).toBe(MAX_BEDROOMS);
  });
});

describe("itemsForHome", () => {
  const items = [
    { id: 1, section: "kitchen_dining" }, { id: 2, section: "bedroom_1" }, { id: 3, section: "bedroom_3" },
    { id: 4, section: "bedroom_4" }, { id: 5, section: "living_room_2" }, { id: 6, section: "living_room" },
  ];
  it("keeps Bedroom 1..N for a home with N bedrooms", () => {
    expect(itemsForHome(items, { bedrooms: 3 }).map((i) => i.id)).toEqual([1, 2, 3, 6]);
  });
  it("uses the default count when the home's rooms are unknown", () => {
    expect(DEFAULT_BEDROOMS).toBe(4);
    expect(itemsForHome(items, { bedrooms: null }).map((i) => i.id)).toEqual([1, 2, 3, 4, 6]);
  });
  it("draws Living Room 2 only after it is added", () => {
    expect(itemsForHome(items, { bedrooms: 4, livingRoom2: true }).map((i) => i.id)).toContain(5);
  });
});

describe("barState", () => {
  it("is green only when every item is answered", () => {
    expect(barState({ done: 3, total: 3 }, 0)).toBe("done");
    expect(barState({ done: 2, total: 3 }, 0)).toBe("partial");
    expect(barState({ done: 0, total: 3 }, 0)).toBe("open");
    expect(barState({ done: 0, total: 0 }, 0)).toBe("open");
  });
});

describe("the redesign migration", () => {
  const sql = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261217071000_walkthrough_sections_redesign.sql"), "utf8");
  const codes = [...sql.matchAll(/^\s+\('([A-Z0-9]+)', '/gm)].map((m) => m[1]);
  it("has no duplicate item codes", () => { expect(new Set(codes).size).toBe(codes.length); });
  it("covers Bedroom 1 to 10 and Living Room 2", () => {
    for (let n = 1; n <= 10; n++) expect(sql).toContain(`'bedroom_${n}'`);
    expect(sql).toContain("'living_room_2'");
  });
  it("lists every section it inserts in the section check", () => {
    const check = sql.slice(sql.indexOf("add constraint"), sql.indexOf("insert into"));
    const used = new Set([...sql.matchAll(/^\s+\('[A-Z0-9]+', '([a-z0-9_]+)'/gm)].map((m) => m[1]));
    for (const s of used) expect(check).toContain(`'${s}'`);
  });
});

describe("orderSections", () => {
  it("puts Resident Care near the end and uses the agreed labels", () => {
    const mk = (section, label = section) => ({ section, label, items: [] });
    const out = orderSections([mk("resident_care"), mk("exterior_rear"), mk("hallways"), mk("living_room"), mk("exterior_front"), mk("staff_room", "Staff Room"), mk("zzz")]);
    expect(out.map((s) => s.section)).toEqual(["exterior_front", "living_room", "hallways", "staff_room", "resident_care", "exterior_rear", "zzz"]);
    expect(out.find((s) => s.section === "staff_room").label).toBe("Caregiver room");
  });
});

describe("fire extinguisher date on file (owner ask 2026-12-29)", () => {
  const items = [{ id: 1, code: "P29", section: "kitchen_dining" }, { id: 2, code: "KD07", section: "kitchen_dining" }];
  it("leaves out only the service-date item while the date is on file and current", () => {
    expect(FIRE_EXTINGUISHER_DATE_ITEM).toBe("KD07");
    expect(itemsForHome(items, { bedrooms: 1, fireExtinguisherOnFile: true }).map((i) => i.code)).toEqual(["P29"]);
    expect(itemsForHome(items, { bedrooms: 1 }).map((i) => i.code)).toEqual(["P29", "KD07"]);
  });
  it("counts a date today or later as current, and nothing else", () => {
    expect(fireExtinguisherOnFile({ fire_extinguisher_expires: "2027-03-01" }, "2026-12-29")).toBe(true);
    expect(fireExtinguisherOnFile({ fire_extinguisher_expires: "2026-12-29" }, "2026-12-29")).toBe(true);
    expect(fireExtinguisherOnFile({ fire_extinguisher_expires: "2026-12-28" }, "2026-12-29")).toBe(false);
    expect(fireExtinguisherOnFile({ fire_extinguisher_expires: null }, "2026-12-29")).toBe(false);
    expect(fireExtinguisherOnFile(null, "2026-12-29")).toBe(false);
    expect(fireExtinguisherOnFile({ fire_extinguisher_expires: "soon" }, "2026-12-29")).toBe(false);
  });
});
