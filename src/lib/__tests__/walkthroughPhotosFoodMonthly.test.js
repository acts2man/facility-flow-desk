// Owner asks of 2026-12-29 (evening) on the walkthrough and the monthly overseer job (migration 20261230190500):
//   front / back main photo every visit ('always'), the food supply numbers per home, leftovers, night lights, LR08 off,
//   the bedroom linen hint, LIC 603 apart from LIC 603A, and the monthly food + fire extinguisher task.
// The database side is proved by supabase/tests/walkthrough_photos_food_monthly/run_local_proof.sh (PROOF_RESULT.txt).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { bedCount, foodSupplyLine, itemsForHome, FOOD_SUPPLY_ITEM } from "@/lib/walkthroughSections";
import {
  PHOTO_ALWAYS, ALWAYS_PHOTO_MISSING_MESSAGE, PHOTO_BLOCKER_MESSAGE, firstBlocker, allBlockers, photoButtonLabel,
} from "@/lib/walkthroughAnswers";

const ROOT = process.cwd();
const migration = () => {
  const dir = join(ROOT, "supabase", "migrations");
  const f = readdirSync(dir).filter((n) => n.endsWith("_walkthrough_photos_food_monthly.sql"));
  expect(f.length).toBe(1);
  return readFileSync(join(dir, f[0]), "utf8");
};

describe("food supply: 3 meals a day x beds x days", () => {
  const rooms = [
    { id: "r1", room_type: "private", capacity: 1 },
    { id: "r2", room_type: "shared_male", capacity: 2 },
    { id: "r3", room_type: "shared_female", capacity: 4 },
    { id: "r4", room_type: "caregiver", capacity: 1 },
    { id: "r5", room_type: "private", capacity: 1, status: "inactive" },
  ];
  it("counts the bed rows in resident bedrooms when the beds are readable", () => {
    const beds = [
      { room_id: "r1" }, { room_id: "r2" }, { room_id: "r2" }, { room_id: "r3" }, { room_id: "r3" }, { room_id: "r3", status: "inactive" },
      { room_id: "r4" }, { room_id: "r5" },
    ];
    expect(bedCount(rooms, beds)).toBe(5);
  });
  it("falls back to the bedrooms' capacity when the beds are not readable", () => {
    expect(bedCount(rooms)).toBe(7);
    expect(bedCount(null)).toBeNull();
    expect(bedCount([{ id: "x", room_type: "caregiver", capacity: 2 }])).toBeNull();
  });
  it("10 beds = 60 perishable meals (2 days) and 210 non-perishable meals (7 days)", () => {
    expect(foodSupplyLine(10)).toBe("This home has 10 beds: 2 days = 3 x 10 x 2 = 60 meals of perishable food; 7 days = 3 x 10 x 7 = 210 meals of non-perishable food.");
    expect(foodSupplyLine(6)).toContain("3 x 6 x 2 = 36 meals");
    expect(foodSupplyLine(6)).toContain("3 x 6 x 7 = 126 meals");
    expect(foodSupplyLine(null)).toBeNull();
    expect(foodSupplyLine(0)).toBeNull();
  });
  it("the P25 hint gets this home's numbers; other items and an unknown bed count are untouched", () => {
    const items = [{ id: "a", code: FOOD_SUPPLY_ITEM, section: "kitchen_dining", check_text: "Count the meals." }, { id: "b", code: "P23", section: "kitchen_dining", check_text: "Fridge." }];
    const withBeds = itemsForHome(items, { bedrooms: 3, beds: 6 });
    expect(withBeds[0].check_text).toBe(`Count the meals. ${foodSupplyLine(6)}`);
    expect(withBeds[1].check_text).toBe("Fridge.");
    expect(items[0].check_text).toBe("Count the meals."); // the source list is not changed
    expect(itemsForHome(items, { bedrooms: 3 })[0].check_text).toBe("Count the meals.");
  });
  it("the migration's P25 hint states the formula with the 10-bed example", () => {
    expect(migration()).toMatch(/3 meals a day x the beds in the home x the days\. Perishable food for 2 days = 3 x beds x 2 \(10 beds = 3 x 10 x 2 = 60 meals\)\. Non-perishable food for 7 days = 3 x beds x 7 \(10 beds = 3 x 10 x 7 = 210 meals\)/);
  });
});

describe("front / back main photo ('always')", () => {
  const front = { id: "ef", code: "EF00", photo_requirement: PHOTO_ALWAYS, label: "Main photo of the front" };
  const plain = { id: "p", code: "P1", photo_requirement: "optional", label: "Plain" };
  it("an unanswered always item stops Continue and Submit", () => {
    expect(firstBlocker([plain, front], { p: { status: "met" } })).toEqual({ item: front, message: ALWAYS_PHOTO_MISSING_MESSAGE });
    expect(allBlockers([plain, front], { p: { status: "met" } }).map((b) => b.message)).toEqual([ALWAYS_PHOTO_MISSING_MESSAGE]);
  });
  it("answered without a photo (any answer, N/A included) still blocks; with a photo it does not", () => {
    for (const status of ["met", "needs_attention", "not_met", "na"]) {
      expect(firstBlocker([front], { ef: { status, photo_paths: [] } })?.message, status).toBe(PHOTO_BLOCKER_MESSAGE);
      expect(firstBlocker([front], { ef: { status, photo_paths: ["w/a.jpg"], note: "x", maintenance_route: "refer" } }), status).toBeNull();
    }
  });
  it("the camera button says the photo is required", () => {
    expect(photoButtonLabel(front, { status: "na", photo_paths: [] })).toMatch(/required/i);
  });
  it("the migration adds EF00 and RX00 as 'always' and the submit check every visit", () => {
    const sql = migration();
    expect(sql).toMatch(/check \(photo_requirement in \('optional', 'required', 'required_if_problem', 'always'\)\)/);
    expect(sql).toMatch(/\('EF00', 'exterior_front'[\s\S]*?'always'/);
    expect(sql).toMatch(/\('RX00', 'exterior_rear'[\s\S]*?'always'/);
    expect(sql).toContain("'Take the main photo of the front and the back of the home before submitting.'");
    expect(sql).toMatch(/revoke all on function public\.walkthrough_submit\(uuid\) from public, anon;/);
  });
});

describe("the other item changes", () => {
  const sql = () => migration();
  it("busy-table rule", () => expect(sql()).toMatch(/^set local lock_timeout = '3s';$/m));
  it("leftovers (KD11) and hallway night lights (HW12)", () => {
    expect(sql()).toMatch(/'KD11', 'kitchen_dining'[\s\S]*?Leftovers are labeled with the date they were made, and thrown out 2 days after that date/);
    expect(sql()).toMatch(/'HW12', 'hallways'[\s\S]*?Night lights light the hallway/);
  });
  it("LR08 is turned off, never deleted; P32 stays", () => {
    expect(sql()).toMatch(/update public\.walkthrough_item set active = false, updated_at = now\(\) where code = 'LR08' and active;/);
    expect(sql()).not.toMatch(/delete from public\.walkthrough_item/i);
  });
  it("the bedroom linen hint names every piece and one spare set per resident", () => {
    expect(sql()).toMatch(/at least one blanket or comforter, a mattress cover, a mattress pad, a bed skirt, a box spring and a bed frame\. Spare: one extra set of bedding for each resident in the home\./);
    expect(sql()).toMatch(/where code ~ '\^B\(0\[1-9\]\|10\)08\$'/);
  });
  it("LIC 603 is its own resident form, right before LIC 603A, with no 2-week renew rule", () => {
    expect(sql()).toMatch(/select 'F01-603', section, section_label, 2614, 'LIC 603'/);
    expect(sql()).toMatch(/where code like 'F01-%' and sort >= 2614/);
    // the renew rule stays on 602 / 603A / 625 only
    expect(sql()).toMatch(/r\.code in \('F01-602', 'F01-603A', 'F01-625'\)/);
  });
});

describe("monthly food and fire extinguisher task", () => {
  it("is a second task per home in the same first-business-day job, with its own type, key and unique index", () => {
    const sql = migration();
    expect(sql).toMatch(/create unique index if not exists uq_task_overseer_monthly_food_safety_once\s+on public\.task \(source_entity_id, assigned_to\)\s+where task_type = 'overseer_monthly_food_safety';/);
    expect(sql).toMatch(/md5\('overseer_monthly_food_safety:' \|\| v_month \|\| ':' \|\| h\.facility_id::text\)::uuid/);
    expect(sql).toContain("'Monthly food and fire extinguisher check - Home #'");
    expect(sql).toContain("check the expiration date on all food in the fridge, freezer and pantry. Throw out anything expired.");
    expect(sql).toContain("make sure one is in the home, where it belongs (they are sometimes taken). Missing: say so in a comment and make a maintenance request.");
    expect(sql).toMatch(/revoke all on function public\.generate_overseer_filter_tasks\(boolean, date\) from public, anon, authenticated;/);
  });
  it("keeps the filter task exactly as 20261230061500 wrote it", () => {
    const old = readFileSync(join(ROOT, "supabase/migrations/20261230061500_monthly_filter_check.sql"), "utf8");
    const sql = migration();
    for (const needle of [
      "v_key   := md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid;",
      "v_title := 'Monthly filter check - Home #' || h.home_number;",
      "'Every filter was checked. Press \"Filters replaced\" if you changed any (add before and after photos), '",
    ]) {
      expect(old).toContain(needle);
      expect(sql).toContain(needle);
    }
  });
});
