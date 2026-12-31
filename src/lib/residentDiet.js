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

/** A resident can follow several diets (Renal + Diabetic). Reads the list, falling back to the single old value. */
export function dietTypesOf(f) {
  const list = Array.isArray(f?.diet_types) ? f.diet_types.filter(Boolean) : [];
  if (list.length) return list;
  return f?.diet_type ? [f.diet_type] : [];
}
/** The special (non-regular) diets only. */
export function specialDiets(f) { return dietTypesOf(f).filter((d) => d !== "regular"); }
/** Reason per diet: the map wins; a single old diet_reason applies when there is only one diet. */
export function dietReasonFor(f, diet) {
  const m = f?.diet_reasons && typeof f.diet_reasons === "object" ? f.diet_reasons : {};
  if (m[diet]) return m[diet];
  return dietTypesOf(f).length <= 1 ? (f?.diet_reason || "") : "";
}
/** Tick or untick a diet. "Regular" stands alone: ticking it clears the rest, ticking any other clears Regular. */
export function toggleDiet(types, diet, on) {
  const cur = Array.isArray(types) ? types : [];
  if (on) return diet === "regular" ? ["regular"] : [...cur.filter((d) => d !== "regular" && d !== diet), diet];
  return cur.filter((d) => d !== diet);
}
/** Keep the reason map to the diets that are still ticked. */
export function reasonsForTypes(types, reasons) {
  const out = {};
  for (const t of types) if (reasons?.[t]) out[t] = reasons[t];
  return out;
}

export function dietIsSpecial(f) {
  const { food_texture } = f || {};
  return specialDiets(f).length > 0 || (!!food_texture && food_texture !== "regular");
}
/** A special diet or texture needs a reason; the doctor's order date is needed when ANY diet is doctor ordered. */
export function dietNeedsReason(f) { return dietIsSpecial(f); }
/** The special diets that still have no reason. A texture with no special diet needs one reason of its own (diet_reason). */
export function dietsMissingReason(f) {
  const sp = specialDiets(f);
  if (sp.length) return sp.filter((d) => !dietReasonFor(f, d));
  return dietIsSpecial(f) && !f.diet_reason ? ["texture"] : [];
}
export function dietNeedsOrderDate(f) {
  const sp = specialDiets(f);
  if (sp.length) return sp.some((d) => dietReasonFor(f, d) === "doctor_ordered");
  return dietIsSpecial(f) && f?.diet_reason === "doctor_ordered";
}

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
  // Only the single diet is copied: home_diet_list falls back to diet_type, and this update must not name columns a pending migration adds.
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

/** Loud label for a texture a visiting overseer must not miss. Regular or not set shows nothing. */
export function textureAlert(foodTexture) {
  return { soft: "SOFT FOOD ONLY", pureed: "PUREE ONLY", liquid: "LIQUIDS ONLY" }[foodTexture] || null;
}
