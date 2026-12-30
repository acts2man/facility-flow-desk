// Whole-room photo in every room section (owner rule 2026-12-29). Screen rules + the migration's own text.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PHOTO_ALWAYS, ALWAYS_PHOTO_MISSING_MESSAGE, ROOM_PHOTO_MISSING_MESSAGE, PHOTO_BLOCKER_MESSAGE, firstBlocker, allBlockers, photoRequired,
} from "@/lib/walkthroughAnswers";
import { itemsForHome, CAREGIVER_ROOM_ITEMS } from "@/lib/walkthroughSections";

const MIG = "supabase/migrations/20261230213500_walkthrough_whole_room_photos.sql";
const sql = () => fs.readFileSync(path.resolve(process.cwd(), MIG), "utf8");
const ROOM_CODES = ["KD00", "HW00", "LR00", "L200", "B0100", "B0200", "B0300", "B0400", "B0500", "B0600", "B0700", "B0800", "B0900", "B1000", "BA00", "SR00"];

describe("screen: whole-room photo items", () => {
  const room = { id: "k", code: "KD00", section: "kitchen_dining", photo_requirement: PHOTO_ALWAYS };
  const front = { id: "f", code: "EF00", section: "exterior_front", photo_requirement: PHOTO_ALWAYS };
  it("an unanswered room photo stops Continue and Submit with the room wording; the front keeps its own", () => {
    expect(firstBlocker([room], {})).toEqual({ item: room, message: ROOM_PHOTO_MISSING_MESSAGE });
    expect(allBlockers([front, room], {}).map((b) => b.message)).toEqual([ALWAYS_PHOTO_MISSING_MESSAGE, ROOM_PHOTO_MISSING_MESSAGE]);
  });
  it("answered without a photo blocks on every answer, N/A included; with a photo it does not", () => {
    for (const status of ["met", "needs_attention", "not_met", "na"]) {
      expect(photoRequired(room, { status })).toBe(true);
      expect(firstBlocker([room], { k: { status, photo_paths: [] } })?.message).toBe(PHOTO_BLOCKER_MESSAGE);
      expect(firstBlocker([room], { k: { status, photo_paths: ["w/k.jpg"] } })).toBeNull();
    }
  });
  it("bedroom photos past the home's count, Living Room 2 when not added, and the caregiver room photo when there is none are not shown", () => {
    const items = [
      { id: 1, code: "B0100", section: "bedroom_1" }, { id: 5, code: "B0500", section: "bedroom_5" },
      { id: 2, code: "L200", section: "living_room_2" }, { id: 3, code: "SR00", section: "staff_room" }, { id: 4, code: "SR02", section: "staff_room" },
    ];
    expect(itemsForHome(items, { bedrooms: 4, livingRoom2: false, caregiverRooms: 0 }).map((i) => i.code)).toEqual(["B0100"]);
    expect(itemsForHome(items, { bedrooms: 5, livingRoom2: true, caregiverRooms: 1 }).map((i) => i.code)).toEqual(["B0100", "B0500", "L200", "SR00", "SR02"]);
    expect(itemsForHome(items, { bedrooms: 5, livingRoom2: true, caregiverRooms: null }).map((i) => i.code)).toContain("SR00");
    expect(CAREGIVER_ROOM_ITEMS).toEqual(["SR02", "SR00"]);
  });
});

describe("migration", () => {
  it("adds the 16 room photo items as 'always', each first in its own section, and laundry / garage as 'required'", () => {
    const s = sql();
    for (const c of ROOM_CODES) expect(s).toMatch(new RegExp(`\\('${c}', '[a-z_0-9]+', '[^']+', \\d+,\\s+'Whole-room photo[^']*',\\s+'cleaning', false, 'always'`));
    for (let n = 1; n <= 10; n += 1) expect(s).toContain(`('B${String(n).padStart(2, "0")}00', 'bedroom_${n}', 'Bedroom ${n}', ${1530 + 30 * (n - 1)},`);
    expect(s).toMatch(/\('LD00', 'laundry', 'Laundry Room', 2099,[\s\S]*?'cleaning', false, 'required'/);
    expect(s).toMatch(/\('GA00', 'garage', 'Garage', 2199,[\s\S]*?'cleaning', false, 'required'/);
    expect(s).toContain("on conflict (code) do nothing;");
  });
  it("leaves out the sections that are not rooms", () => {
    const s = sql();
    for (const sec of ["compliance", "toxins", "forms", "resident_care", "resident_check"]) expect(s).not.toMatch(new RegExp(`', '${sec}', '`));
  });
  it("submit: front / back owed always; a room photo only once its section has an answer", () => {
    const s = sql();
    expect(s).toContain("and i.code in ('EF00', 'RX00')");
    expect(s).toContain("'Take the main photo of the front and the back of the home before submitting.'");
    expect(s).toMatch(/i\.code not in \('EF00', 'RX00'\)\s+and exists \(select 1 from public\.walkthrough_answer s join public\.walkthrough_item si on si\.id = s\.item_id\s+where s\.walkthrough_id = w\.id and si\.section = i\.section\)/);
    expect(s).toContain("'Take the whole-room photo in each room you checked before submitting.'");
    expect(s).toContain("revoke all on function public.walkthrough_submit(uuid) from public, anon;");
  });
  it("the rest of walkthrough_submit is the live body from 20261230190500, unchanged", () => {
    const prev = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations/20261230190500_walkthrough_photos_food_monthly.sql"), "utf8");
    const fn = (t) => t.slice(t.indexOf("create or replace function public.walkthrough_submit"), t.indexOf("grant execute on function public.walkthrough_submit(uuid)"));
    const strip = (t) => t.replace(/ {2}-- 'always' \(owner rule[\s\S]*?(?= {2}if w\.is_practice then)/, "");
    expect(strip(fn(sql()))).toBe(strip(fn(prev)));
  });
});
