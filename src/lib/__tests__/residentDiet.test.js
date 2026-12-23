import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DIET_TYPES, FOOD_TEXTURES, parseAllergies, dietNeedsOrderDate } from "@/lib/residentDiet";

const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261225073000_resident_diet.sql"), "utf8");
const listIn = (name) => sql.match(new RegExp(`${name}\\s+check \\(\\w+ is null or \\w+ in \\(([^)]*)\\)`))[1].match(/'(\w+)'/g).map((s) => s.replace(/'/g, ""));

describe("resident diet", () => {
  it("screen options match the database CHECKs", () => {
    expect(DIET_TYPES.map((d) => d[0])).toEqual(listIn("resident_diet_type_check"));
    expect(FOOD_TEXTURES.map((d) => d[0])).toEqual(listIn("resident_food_texture_check"));
  });
  it("parses allergies", () => {
    expect(parseAllergies("nuts, Dairy ,NUTS;;eggs\n")).toEqual(["nuts", "Dairy", "eggs"]);
    expect(parseAllergies("")).toEqual([]);
  });
  it("needs an order date only for a non-regular diet or texture", () => {
    expect(dietNeedsOrderDate({ diet_type: "regular", food_texture: "regular" })).toBe(false);
    expect(dietNeedsOrderDate({ diet_type: "diabetic" })).toBe(true);
    expect(dietNeedsOrderDate({ food_texture: "pureed" })).toBe(true);
  });
  it("migration gates both functions, revokes anon and stamps with effective_actor_uuid", () => {
    expect((sql.match(/maintenance_review_scope_ok/g) || []).length).toBe(2);
    expect(sql).toMatch(/revoke all on function public\.home_diet_save[^;]*from public, anon/);
    expect(sql).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
  });
});
