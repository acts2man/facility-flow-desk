// Home Setup drives the walkthrough's room rows (owner decision 2026-12-18): one hot-water row per bathroom (P21B), one
// "locked" row per caregiver room (SR02), and no Caregiver Room section when the setup says 0 caregiver rooms.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { itemsForHome, setupCount, setupRowNames } from "@/lib/walkthroughSections";
import { isResidentItem } from "@/lib/walkthroughResidents";
import { rowWording } from "@/lib/walkthroughAnswers";

const P21B = { id: "b", code: "P21B", section: "bathrooms", per_resident: true };
const SR02 = { id: "c", code: "SR02", section: "staff_room", per_resident: true };
const BA02 = { id: "d", code: "BA02", section: "bathrooms", per_resident: false };

describe("setupCount", () => {
  it("reads whole numbers and treats blanks and junk as not set", () => {
    expect([0, 1, "3", 25].map(setupCount)).toEqual([0, 1, 3, 20]);
    expect([null, undefined, "", "x", -1, 1.5].map(setupCount)).toEqual([null, null, null, null, null, null]);
  });
});

describe("setupRowNames", () => {
  it("one row per bathroom and per caregiver room, named in order", () => {
    const setup = { bathrooms: 3, staff_rooms: 2 };
    expect(setupRowNames(P21B, setup)).toEqual(["Bathroom 1", "Bathroom 2", "Bathroom 3"]);
    expect(setupRowNames(SR02, setup)).toEqual(["Caregiver room 1", "Caregiver room 2"]);
  });
  it("setup not filled in (or none to read): one row each", () => {
    expect(setupRowNames(P21B, null)).toEqual(["Bathroom 1"]);
    expect(setupRowNames(SR02, { bathrooms: null })).toEqual(["Caregiver room 1"]);
  });
  it("0 means none, and other items are never filled from setup", () => {
    expect(setupRowNames(SR02, { staff_rooms: 0 })).toEqual([]);
    expect(setupRowNames(BA02, { bathrooms: 2 })).toBeNull();
  });
});

describe("itemsForHome and the caregiver room", () => {
  it("drops the caregiver-room rows only when setup says 0", () => {
    const items = [P21B, SR02, BA02];
    expect(itemsForHome(items, { bedrooms: 2, caregiverRooms: 0 }).map((i) => i.code)).toEqual(["P21B", "BA02"]);
    expect(itemsForHome(items, { bedrooms: 2, caregiverRooms: null }).map((i) => i.code)).toEqual(["P21B", "SR02", "BA02"]);
    expect(itemsForHome(items, { bedrooms: 2, caregiverRooms: 2 }).map((i) => i.code)).toEqual(["P21B", "SR02", "BA02"]);
  });
});

describe("room rows are never residents", () => {
  it("P21B and SR02 are not resident items and speak of rooms", () => {
    expect(isResidentItem(P21B)).toBe(false);
    expect(isResidentItem(SR02)).toBe(false);
    expect(rowWording(SR02).addLabel).toBe("Add another caregiver room");
  });
});

describe("the migration", () => {
  const sql = fs.readFileSync("supabase/migrations/20261218150500_walkthrough_setup_rows.sql", "utf8");
  it("switches P21B on in Bathroom(s), adds SR02 as a row item, switches SR01 off, and deletes nothing", () => {
    expect(sql).toMatch(/set section = 'bathrooms'[\s\S]*active = true[\s\S]*where code = 'P21B'/);
    expect(sql).toMatch(/\('SR02', 'staff_room'[^\n]*, true, false, 'health_safety'/);
    expect(sql).toMatch(/set active = false where code = 'SR01'/);
    expect(sql).not.toMatch(/\bdelete\b|\bdrop\b|\btruncate\b/i);
  });
});
