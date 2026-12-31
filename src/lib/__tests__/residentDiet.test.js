import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dietTypesOf, specialDiets, dietReasonFor, toggleDiet, reasonsForTypes, dietsMissingReason, DIET_TYPES, DIET_REASONS, FOOD_TEXTURES, parseAllergies, dietNeedsOrderDate, dietNeedsReason, normalizeLegacyDiet, dietFromAssessment, dietFromAssessments, DIET_EXTRAS, dietNeedsInRateAnswer } from "@/lib/residentDiet";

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
  it("old assessment labels map onto the shared codes", () => {
    expect(normalizeLegacyDiet({ diet_type: "Mechanical soft" })).toEqual({ diet_type: "", food_texture: "soft" });
    expect(normalizeLegacyDiet({ diet_type: "Diabetic" })).toEqual({ diet_type: "diabetic", food_texture: "" });
    expect(normalizeLegacyDiet({ diet_type: "halal", food_texture: "pureed" })).toEqual({ diet_type: "halal", food_texture: "pureed" });
  });
  it("copies a placement assessment onto the resident, and nothing when it is empty", () => {
    expect(dietFromAssessment({ diet_type: "vegan", diet_reason: "religious", food_allergies: "nuts, soy", dietary_preferences: "no onions" }))
      .toEqual({ diet_type: "vegan", food_texture: null, diet_reason: "religious", diet_extras: [], diet_other_text: null, diet_store_avoid: null, diet_in_rate: null, food_allergies: ["nuts", "soy"], diet_note: "no onions" });
    expect(dietFromAssessment({ diet_type: "low_sodium", diet_extras: ["organic", "other", "junk"], diet_other_text: "no walmart food", diet_store_avoid: " Walmart ", diet_in_rate: "no" }))
      .toMatchObject({ diet_extras: ["organic", "other"], diet_other_text: "no walmart food", diet_store_avoid: "Walmart", diet_in_rate: "no" });
    expect(dietFromAssessment({ diet_extras: ["organic"] })).not.toBeNull();
    expect(dietFromAssessment({ diet_type: "", food_allergies: "" })).toBeNull();
    expect(dietFromAssessment(null)).toBeNull();
  });
  it("assessment migration CHECKs match the shared lists", () => {
    const m = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230020100_in_person_assessment_diet_reason.sql"), "utf8");
    for (const [v] of [...DIET_REASONS, ...FOOD_TEXTURES]) expect(m).toContain(`'${v}'`);
  });
  it("asks the in-rate question only for a special diet; extras are in the database CHECK", () => {
    expect(dietNeedsInRateAnswer({ diet_type: "regular" })).toBe(false);
    expect(dietNeedsInRateAnswer({ diet_type: "vegan" })).toBe(true);
    expect(dietNeedsInRateAnswer({ diet_type: "regular", diet_extras: ["organic"] })).toBe(true);
    const m = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230020100_in_person_assessment_diet_reason.sql"), "utf8");
    for (const [v] of DIET_EXTRAS) expect(m).toContain(`'${v}'`);
  });
  it("conversion: no assessment converts with nothing to copy; old label and full assessments copy the diet", () => {
    expect(dietFromAssessments([])).toBeNull();
    expect(dietFromAssessments(undefined)).toBeNull();
    expect(dietFromAssessments([{ diet_type: "Mechanical soft", created_at: "2026-01-01" }])).toMatchObject({ diet_type: null, food_texture: "soft" });
    const full = { created_at: "2026-02-01", diet_type: "low_sodium", diet_reason: "personal_choice", food_texture: "soft", diet_extras: ["organic", "other"],
      diet_other_text: "no walmart food", diet_store_avoid: "Walmart", diet_in_rate: "no", food_allergies: "nuts" };
    expect(dietFromAssessments([{ created_at: "2026-01-01", diet_type: "Diabetic" }, full])).toMatchObject({
      diet_type: "low_sodium", diet_reason: "personal_choice", food_texture: "soft", diet_extras: ["organic", "other"],
      diet_other_text: "no walmart food", diet_store_avoid: "Walmart", diet_in_rate: "no", food_allergies: ["nuts"] });
  });
  it("several diets per resident, each with its own reason", () => {
    expect(dietTypesOf({ diet_type: "renal" })).toEqual(["renal"]);
    expect(dietTypesOf({ diet_types: ["renal", "diabetic"], diet_type: "renal" })).toEqual(["renal", "diabetic"]);
    expect(dietTypesOf({})).toEqual([]);
    expect(toggleDiet(["renal"], "diabetic", true)).toEqual(["renal", "diabetic"]);
    expect(toggleDiet(["renal", "diabetic"], "renal", false)).toEqual(["diabetic"]);
    expect(toggleDiet(["renal", "diabetic"], "regular", true)).toEqual(["regular"]);
    expect(toggleDiet(["regular"], "vegan", true)).toEqual(["vegan"]);
    expect(specialDiets({ diet_types: ["regular"] })).toEqual([]);
    // an old single diet keeps its old single reason; with two diets only the map counts
    expect(dietReasonFor({ diet_type: "renal", diet_reason: "doctor_ordered" }, "renal")).toBe("doctor_ordered");
    expect(dietReasonFor({ diet_types: ["renal", "vegan"], diet_reason: "doctor_ordered" }, "vegan")).toBe("");
    const f = { diet_types: ["renal", "vegan"], diet_reasons: { renal: "doctor_ordered" } };
    expect(dietsMissingReason(f)).toEqual(["vegan"]);
    expect(dietNeedsOrderDate(f)).toBe(true);
    expect(dietNeedsOrderDate({ diet_types: ["vegan"], diet_reasons: { vegan: "religious" } })).toBe(false);
    expect(reasonsForTypes(["renal"], { renal: "doctor_ordered", vegan: "religious" })).toEqual({ renal: "doctor_ordered" });
  });
  it("migration for several diets: backfills, checks the list, keeps the main diet in step and revokes anon", () => {
    const m = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20270102020500_resident_multiple_diets.sql"), "utf8");
    expect(m).toMatch(/set local lock_timeout/);
    for (const [v] of DIET_TYPES) expect(m).toContain(`'${v}'`);
    expect(m).toMatch(/update public\.resident set[\s\S]*array\[diet_type\]/);
    expect(m).toMatch(/diet_type = v_main/);
    expect(m).toMatch(/revoke all on function public\.home_diet_save[^;]*from public, anon/);
    expect((m.match(/maintenance_review_scope_ok/g) || []).length).toBe(2);
  });
});

import { textureAlert } from "@/lib/residentDiet";
import { readFileSync as rfs, readdirSync as rds } from "node:fs";
describe("diet follow-ups (self neglect, texture alert, charge note)", () => {
  const mig = rfs("supabase/migrations/20270103121000_diet_flags_other_text_charge_note.sql", "utf8");
  it("textureAlert is loud for soft, pureed and liquid and silent otherwise", () => {
    expect(textureAlert("pureed")).toBe("PUREE ONLY");
    expect(textureAlert("soft")).toBe("SOFT FOOD ONLY");
    expect(textureAlert("liquid")).toBe("LIQUIDS ONLY");
    expect(textureAlert("regular")).toBeNull();
    expect(textureAlert(null)).toBeNull();
  });
  it("the migration adds the two flags and keeps the other-diet text", () => {
    expect(mig).toContain("Self Neglect - Medications");
    expect(mig).toContain("Self Neglect - Mobility");
    expect(mig).toContain("'other' = any(v_types)");
  });
  it("the charge note is a separate table and touches no billing object", () => {
    expect(mig).toMatch(/revoke all on public\.resident_diet_charge_note from public, anon, authenticated/);
    expect(mig).toContain("can_write_billing_data()");
    for (const bad of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias", "invoice_line_item", "collection_case", "intercompany_transfer", "drop ", "delete from", "truncate"]) {
      expect(mig.toLowerCase()).not.toContain(bad);
    }
  });
});
