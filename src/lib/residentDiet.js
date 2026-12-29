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
