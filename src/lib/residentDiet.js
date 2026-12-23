// Resident diet options (home menus, step 1). The same values are CHECKed in migration 20261225073000_resident_diet.sql;
// residentDiet.test.js fails if the two drift.
export const DIET_TYPES = [
  ["regular", "Regular"], ["diabetic", "Diabetic"], ["low_sodium", "Low sodium"],
  ["renal", "Renal"], ["cardiac", "Cardiac"], ["other", "Other (see note)"],
];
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

/** A diet change needs the date of the doctor's order when diet or texture is anything but regular. */
export function dietNeedsOrderDate({ diet_type, food_texture }) {
  return (!!diet_type && diet_type !== "regular") || (!!food_texture && food_texture !== "regular");
}
