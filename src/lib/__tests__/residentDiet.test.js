import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DIET_TYPES, DIET_REASONS, FOOD_TEXTURES, parseAllergies, dietNeedsOrderDate, dietNeedsReason } from "@/lib/residentDiet";

const sql1 = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261229140500_resident_diet.sql"), "utf8");
const sql2 = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230020000_diet_options_reason_self_neglect.sql"), "utf8");
const sql = sql2; // the newest definition of the checks and functions
const listIn = (name, src = sql) => src.match(new RegExp(`${name}\\s+check \\(\\w+ is null or \\w+ in \\(([^)]*)\\)`))[1].match(/'(\w+)'/g).map((s) => s.replace(/'/g, ""));

describe("resident diet", () => {
  it("screen options match the database CHECKs", () => {
    expect(DIET_TYPES.map((d) => d[0])).toEqual(listIn("resident_diet_type_check"));
    expect(FOOD_TEXTURES.map((d) => d[0])).toEqual(listIn("resident_food_texture_check", sql1));
    expect(DIET_REASONS.map((d) => d[0])).toEqual(listIn("resident_diet_reason_check"));
  });
  it("parses allergies", () => {
    expect(parseAllergies("nuts, Dairy ,NUTS;;eggs\n")).toEqual(["nuts", "Dairy", "eggs"]);
    expect(parseAllergies("")).toEqual([]);
  });
  it("offers vegetarian, vegan, halal and kosher", () => {
    const v = DIET_TYPES.map((d) => d[0]);
    for (const k of ["vegetarian", "vegan", "halal", "kosher", "low_sodium"]) expect(v).toContain(k);
  });
  it("needs a reason for a special diet, and the order date only when doctor ordered", () => {
    expect(dietNeedsReason({ diet_type: "regular", food_texture: "regular" })).toBe(false);
    expect(dietNeedsReason({ diet_type: "vegan" })).toBe(true);
    expect(dietNeedsOrderDate({ diet_type: "diabetic", diet_reason: "doctor_ordered" })).toBe(true);
    expect(dietNeedsOrderDate({ diet_type: "kosher", diet_reason: "religious" })).toBe(false);
    expect(dietNeedsOrderDate({ food_texture: "pureed", diet_reason: "doctor_ordered" })).toBe(true);
  });
  it("adds the Self Neglect - Diet flag in the database and the screen catalog", async () => {
    expect(sql).toContain("'Self Neglect - Diet'");
    const { STANDARD_HEALTH_FLAG_NAMES } = await import("@/lib/healthFlags");
    expect(STANDARD_HEALTH_FLAG_NAMES).toContain("Self Neglect - Diet");
  });
  it("migration gates both functions, revokes anon and stamps with effective_actor_uuid", () => {
    expect((sql.match(/maintenance_review_scope_ok/g) || []).length).toBe(2);
    expect(sql).toMatch(/drop function if exists public\.home_diet_save\(uuid, uuid, text, text, text\[\], text, date\)/);
    expect(sql).toMatch(/revoke all on function public\.home_diet_save[^;]*from public, anon/);
    expect(sql).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
  });
});
