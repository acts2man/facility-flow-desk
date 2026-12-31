// Every room the home has owes its whole-room photo at Submit (owner rule 2026-12-29), and the Review step warns when Home Setup
// is not saved. Screen rules, the migration's own text, and the twin of the server's room list.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { itemsForHome, roomsNotChecked, homeSetupMissing, ROOM_SECTIONS, SECTION_ORDER } from "@/lib/walkthroughSections";

const MIG = "supabase/migrations/20261230235700_walkthrough_room_photo_every_room.sql";
const PREV = "supabase/migrations/20261230231500_walkthrough_whole_room_photos.sql";
const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");

// The 16 room photo items as live has them (read 2026-12-30).
const ROOM_ITEMS = [
  ["KD00", "kitchen_dining"], ["HW00", "hallways"], ["LR00", "living_room"], ["L200", "living_room_2"],
  ...Array.from({ length: 10 }, (_, k) => [`B${String(k + 1).padStart(2, "0")}00`, `bedroom_${k + 1}`]),
  ["BA00", "bathrooms"], ["SR00", "staff_room"],
].map(([code, section]) => ({ id: code, code, section, section_label: section, photo_requirement: "always" }));

// The server's rule, written out in JS from the migration (owned = owed even with no answer in the room).
function serverOwed({ bedrooms, livingRooms, staffRooms }) {
  return ROOM_ITEMS.filter((i) => {
    if (["KD00", "HW00", "LR00", "BA00"].includes(i.code)) return true;
    const m = /^bedroom_(\d+)$/.exec(i.section);
    if (m) return Number(m[1]) <= bedrooms;
    if (i.code === "L200") return (livingRooms ?? 0) >= 2;
    if (i.code === "SR00") return staffRooms !== 0;
    return false;
  }).map((i) => i.code);
}

describe("the database owes exactly the room photos the screen shows", () => {
  for (const bedrooms of [0, 1, 4, 10]) for (const lr of [null, 1, 2]) for (const sr of [null, 0, 1]) {
    it(`bedrooms ${bedrooms}, living rooms ${lr}, caregiver rooms ${sr}`, () => {
      const shown = itemsForHome(ROOM_ITEMS, { bedrooms, livingRoom2: (lr ?? 0) >= 2, caregiverRooms: sr }).map((i) => i.code);
      expect(serverOwed({ bedrooms, livingRooms: lr, staffRooms: sr })).toEqual(shown);
    });
  }
  it("a practice walkthrough (no home) counts 4 bedrooms on both sides", () => {
    const shown = itemsForHome(ROOM_ITEMS, { bedrooms: null }).map((i) => i.code);
    expect(serverOwed({ bedrooms: 4, livingRooms: null, staffRooms: null })).toEqual(shown);
  });
});

describe("Review warning when Home Setup is not saved", () => {
  const items = [...ROOM_ITEMS.slice(0, 6), { id: "LD01", code: "LD01", section: "laundry", section_label: "Laundry Room" }];
  it("homeSetupMissing: only a read that answered with no counts at all", () => {
    expect(homeSetupMissing({ living_rooms: null, staff_rooms: null, bathrooms: null })).toBe(true);
    expect(homeSetupMissing({ living_rooms: 1, staff_rooms: null, bathrooms: null })).toBe(false);
    expect(homeSetupMissing({ living_rooms: null, staff_rooms: 0, bathrooms: null })).toBe(false);
    expect(homeSetupMissing(null)).toBe(false); // practice or unreadable
    expect(homeSetupMissing(undefined)).toBe(false); // still reading
  });
  it("lists the rooms with no answer, in walking order; nothing once Home Setup is saved", () => {
    const blank = { living_rooms: null, staff_rooms: null, bathrooms: null };
    const answers = { KD00: { status: "met" }, B0100: { status: "na" } };
    expect(roomsNotChecked(items, answers, blank)).toEqual(["living_room", "living_room_2", "hallways", "bedroom_2", "Laundry Room"]);
    expect(roomsNotChecked(items, answers, { living_rooms: 1, staff_rooms: 1, bathrooms: 2 })).toEqual([]);
    expect(roomsNotChecked(items, answers, null)).toEqual([]);
  });
  it("covers every room section and only room sections", () => {
    for (const s of ROOM_SECTIONS) expect(SECTION_ORDER).toContain(s);
    for (const s of ["compliance", "toxins", "forms", "resident_care", "resident_check", "exterior_front", "exterior_rear"]) expect(ROOM_SECTIONS).not.toContain(s);
  });
});

describe("migration", () => {
  const s = read(MIG);
  it("owes the always rooms, bedrooms up to the home's count, Living Room 2 / caregiver room by Home Setup", () => {
    expect(s).toContain("i.code in ('KD00', 'HW00', 'LR00', 'BA00')");
    expect(s).toContain("substring(i.section from '[0-9]+')::int <= v_bedrooms");
    expect(s).toContain("(i.code = 'L200' and coalesce(v_living_rooms, 0) >= 2)");
    expect(s).toContain("(i.code = 'SR00' and v_staff_rooms is distinct from 0)");
    expect(s).toMatch(/rm\.room_type in \('private', 'shared_male', 'shared_female'\)\s+and rm\.status is distinct from 'inactive'/);
    expect(s).toContain("if w.facility_id is null then\n    v_bedrooms := 4;");
    expect(s).toContain("set local lock_timeout = '3s';");
    expect(s).toContain("revoke all on function public.walkthrough_submit(uuid) from public, anon;");
  });
  it("is the live body from 20261230231500 with only the room block and four variables changed", () => {
    const fn = (t) => t.slice(t.indexOf("create or replace function public.walkthrough_submit"), t.indexOf("grant execute on function public.walkthrough_submit(uuid)"));
    const strip = (t) => t
      .replace("  v_bedrooms int; v_living_rooms int; v_staff_rooms int; v_missing_room text;\n", "")
      .replace(/ {2}-- Which rooms owe a whole-room photo[\s\S]*?A whole-room photo is still needed before submitting: [\s\S]*?\n {2}end if;\n/, "@@ROOMS@@")
      .replace(/ {2}if exists \(select 1 from public\.walkthrough_item i\n\s+where i\.active and i\.photo_requirement = 'always' and not i\.per_resident\n\s+and i\.code not in \('EF00', 'RX00'\)[\s\S]*?Take the whole-room photo in each room you checked before submitting\.'\);\n {2}end if;\n/, "@@ROOMS@@");
    expect(strip(fn(s))).toContain("@@ROOMS@@");
    expect(strip(fn(s))).toBe(strip(fn(read(PREV))));
  });
  it("the local proof ran and passed", () => {
    const txt = read("supabase/tests/walkthrough_room_photo_every_room/PROOF_RESULT.txt");
    expect(txt).toContain("walkthrough_submit md5 = 71f907b7460e8d66d423472fe6d332a6  (identical to live)");
    expect(txt).toMatch(/SUMMARY: 16 pass, 0 fail/);
    expect(txt).toContain("ALL CHECKS PASSED");
  });
});
