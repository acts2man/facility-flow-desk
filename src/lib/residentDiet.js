// Resident diet options (home menus, step 1). The same values are CHECKed in migration 20261229140500_resident_diet.sql;
// residentDiet.test.js fails if the two drift.
export const DIET_TYPES = [
  ["regular", "Regular"], ["diabetic", "Diabetic"], ["low_sodium", "Low sodium"],
  ["renal", "Renal"], ["cardiac", "Cardiac"], ["vegetarian", "Vegetarian"], ["vegan", "Vegan"],
  ["halal", "Halal"], ["kosher", "Kosher"], ["other", "Other (see note)"],
];
// Why the diet is followed. Only a doctor's order is part of the care plan; the other two may be a chargeable
// optional service (billing rules still to come, see docs/HOME_DIET_BILLING_PLAN.md).
export const DIET_REASONS = [["doctor_ordered", "Doctor ordered"], ["religious", "Religious"], ["personal_choice", "Personal choice"]];
// Choices that can go ON TOP of the main diet (several at once): organic foods, or "other" with a text box.
export const DIET_EXTRAS = [["organic", "Organic foods"], ["other", "Other (say what)"]];
export const FOOD_TEXTURES = [["regular", "Regular"], ["soft", "Soft"], ["pureed", "Pureed"], ["liquid", "Liquid"]];

/** "nuts, Dairy ,nuts" -> ["nuts", "Dairy"] (trimmed, no blanks, no repeats ignoring case). */
export function parseAllergies(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text || "").split(/[,;\n]/)) {
    const t = part.trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}

export function dietIsSpecial({ diet_type, food_texture }) {
  return (!!diet_type && diet_type !== "regular") || (!!food_texture && food_texture !== "regular");
}
/** A special diet or texture needs a reason; the doctor's order date is needed only when the reason is "doctor ordered". */
export function dietNeedsReason(f) { return dietIsSpecial(f); }
export function dietNeedsOrderDate({ diet_reason, ...rest }) { return dietIsSpecial(rest) && diet_reason === "doctor_ordered"; }

const LEGACY_DIET = {
  regular: { diet_type: "regular" }, "mechanical soft": { food_texture: "soft" }, pureed: { food_texture: "pureed" },
  liquid: { food_texture: "liquid" }, diabetic: { diet_type: "diabetic" }, other: { diet_type: "other" },
};
/** Old assessments stored the diet as a label ("Mechanical soft"). Returns { diet_type, food_texture } in the shared codes. */
export function normalizeLegacyDiet({ diet_type, food_texture } = {}) {
  const raw = String(diet_type || "").trim();
  const known = DIET_TYPES.some(([v]) => v === raw);
  const legacy = !known && raw ? LEGACY_DIET[raw.toLowerCase()] : null;
  return {
    diet_type: known ? raw : (legacy?.diet_type || ""),
    food_texture: food_texture || legacy?.food_texture || "",
  };
}

/** What to copy from a placement assessment onto a new resident's diet fields; null when the assessment says nothing. */
export function dietFromAssessment(a) {
  if (!a) return null;
  const { diet_type, food_texture } = normalizeLegacyDiet(a);
  const food_allergies = parseAllergies(a.food_allergies);
  const diet_reason = DIET_REASONS.some(([v]) => v === a.diet_reason) ? a.diet_reason : "";
  const diet_note = String(a.dietary_preferences || "").trim().slice(0, 500);
  const diet_extras = (Array.isArray(a.diet_extras) ? a.diet_extras : []).filter((x) => DIET_EXTRAS.some(([v]) => v === x));
  const diet_other_text = diet_extras.includes("other") ? String(a.diet_other_text || "").trim().slice(0, 300) || null : null;
  const diet_store_avoid = String(a.diet_store_avoid || "").trim().slice(0, 100) || null;
  const diet_in_rate = a.diet_in_rate === "yes" || a.diet_in_rate === "no" ? a.diet_in_rate : null;
  if (!diet_type && !food_texture && !food_allergies.length && !diet_note && !diet_extras.length && !diet_store_avoid) return null;
  return { diet_type: diet_type || null, food_texture: food_texture || null, diet_reason: diet_reason || null,
    diet_extras, diet_other_text, diet_store_avoid, diet_in_rate, food_allergies, diet_note: diet_note || null };
}

/** The in-rate question matters whenever any special diet, texture or extra is picked. */
export function dietNeedsInRateAnswer(f) {
  return dietIsSpecial(f) || (Array.isArray(f.diet_extras) && f.diet_extras.length > 0);
}

/** Diet to copy at conversion from the lead's assessments: newest one wins; none or empty -> null (conversion goes on untouched). */
export function dietFromAssessments(list) {
  const newest = [...(Array.isArray(list) ? list : [])].sort((x, y) => String(y?.created_at || "").localeCompare(String(x?.created_at || "")))[0];
  return dietFromAssessment(newest);
}
