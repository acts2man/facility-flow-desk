import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { cycleDayFor, slotsByDay, normalizeMenu, MEAL_TYPES, CYCLE_LENGTH } from "@/lib/homeMenu";

const sql = fs.readFileSync("supabase/migrations/20261225120000_home_menu_recipes.sql", "utf8");

describe("home menu", () => {
  it("cycles 14 days and repeats weeks", () => {
    expect(cycleDayFor("2026-12-28", "2026-12-28")).toBe(1);
    expect(cycleDayFor("2027-01-10", "2026-12-28")).toBe(14);
    expect(cycleDayFor("2027-01-11", "2026-12-28")).toBe(1);
    expect(cycleDayFor("2026-12-27", "2026-12-28")).toBe(14);
  });
  it("groups slots and normalizes", () => {
    expect(slotsByDay([{ day_no: 2, meal_type: "lunch", label: "x" }])[2].lunch[0].label).toBe("x");
    const two = slotsByDay([{ day_no: 1, meal_type: "snack", slot_no: 2, label: "b" }, { day_no: 1, meal_type: "snack", slot_no: 1, label: "a" }]);
    expect(two[1].snack.map((s) => s.label)).toEqual(["a", "b"]);
    expect(normalizeMenu(null)).toBeNull();
    expect(normalizeMenu({ can_edit: true }).slots).toEqual([]);
  });
  it("screen meal types match the migration check", () => {
    for (const m of MEAL_TYPES) expect(sql).toContain(`'${m.value}'`);
    expect(CYCLE_LENGTH).toBe(14);
    expect(sql).toContain("day_no between 1 and 14");
  });
  it("migration is locked down", () => {
    expect(sql).toContain("alter table public.menu_recipe enable row level security");
    expect(sql).toContain("revoke all on public.menu_cycle_slot from public, anon, authenticated");
    expect(sql).toMatch(/revoke all on function public\.menu_slot_save/);
    expect(sql).toContain("effective_actor_uuid");
    expect(sql).not.toMatch(/Troy/);
  });
});
