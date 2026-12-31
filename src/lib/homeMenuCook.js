// Home menu step 3: the cook screen and the weekly shopping list. Pure rules; everything is computed from the
// residents placed in the home TODAY (home_diet_list), so a move-in, a discharge or a diet change shows at once.
import { MEAL_TYPES, MENU_ANCHOR_DATE, addDays, cycleDayFor, slotsByDay } from "@/lib/homeMenu";

export const DIET_LABELS = {
  regular: "Regular", diabetic: "Diabetic", low_sodium: "Low sodium", renal: "Renal", cardiac: "Cardiac",
  vegetarian: "Vegetarian", vegan: "Vegan", halal: "Halal", kosher: "Kosher", other: "Other",
};

export function dietsOf(r) {
  const list = Array.isArray(r?.diet_types) && r.diet_types.length ? r.diet_types : r?.diet_type ? [r.diet_type] : [];
  return list.length ? list : ["regular"];
}

export function headcountByDiet(residents) {
  const list = Array.isArray(residents) ? residents : [];
  const byDiet = {};
  const byTexture = {};
  for (const r of list) {
    for (const d of dietsOf(r)) byDiet[d] = (byDiet[d] || 0) + 1;
    if (r.food_texture && r.food_texture !== "regular") byTexture[r.food_texture] = (byTexture[r.food_texture] || 0) + 1;
  }
  return { total: list.length, byDiet, byTexture };
}

const norm = (s) => String(s || "").toLowerCase().trim();

// Residents whose listed allergy matches something the recipe contains. Matches the food-allergy list
// word for word (either side may contain the other), and the free-text allergies note by word.
export function allergyWarnings(recipe, residents) {
  const allergens = (recipe?.allergens || []).map(norm).filter(Boolean);
  if (!allergens.length) return [];
  const out = [];
  for (const r of residents || []) {
    const listed = (r.food_allergies || []).map(norm);
    const text = norm(r.allergies_text);
    const hits = allergens.filter((a) =>
      listed.some((l) => l && (l.includes(a) || a.includes(l))) || (text && text.includes(a)));
    if (hits.length) out.push({ resident: r, allergens: hits });
  }
  return out;
}

// One day's meals: each slot with its recipe (if any), the headcount, the diets present and any allergy warnings.
export function dayPlan(menu, dateStr, residents, anchor = MENU_ANCHOR_DATE) {
  const day = cycleDayFor(dateStr, anchor);
  const byDay = slotsByDay(menu?.slots);
  const recipeById = Object.fromEntries((menu?.recipes || []).map((r) => [r.id, r]));
  const hc = headcountByDiet(residents);
  const meals = MEAL_TYPES.map((m) => ({
    meal: m,
    slots: (byDay[day]?.[m.value] || []).map((s) => {
      const recipe = s.recipe_id ? recipeById[s.recipe_id] || null : null;
      return { slot: s, recipe, warnings: recipe ? allergyWarnings(recipe, residents) : [] };
    }),
  }));
  return { day, date: dateStr, headcount: hc, meals };
}

const round = (n) => Math.round(n * 100) / 100;

// Weekly shopping list: every ingredient of every meal in the window x the headcount in the home now.
// Meals with no recipe yet are listed so nobody thinks the list is complete when it is not.
export function shoppingList(menu, residents, startDate, days = 7, anchor = MENU_ANCHOR_DATE) {
  const people = (residents || []).length;
  const byDay = slotsByDay(menu?.slots);
  const recipeById = Object.fromEntries((menu?.recipes || []).map((r) => [r.id, r]));
  const lines = new Map();
  const missing = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(startDate, i);
    const day = cycleDayFor(date, anchor);
    for (const m of MEAL_TYPES) {
      for (const s of byDay[day]?.[m.value] || []) {
        const recipe = s.recipe_id ? recipeById[s.recipe_id] : null;
        if (!recipe) { missing.push({ date, meal: m.label, label: s.label }); continue; }
        for (const ing of recipe.ingredients || []) {
          const key = `${norm(ing.item)}|${norm(ing.unit)}`;
          const cur = lines.get(key) || { item: ing.item, unit: ing.unit, qty: 0 };
          cur.qty += (Number(ing.qty) || 0) * people;
          lines.set(key, cur);
        }
      }
    }
  }
  const items = [...lines.values()].map((l) => ({ ...l, qty: round(l.qty) }))
    .sort((a, b) => String(a.item).localeCompare(String(b.item)));
  const buyElsewhere = (residents || []).filter((r) => norm(r.diet_store_avoid)).map((r) => ({ resident: r, note: r.diet_store_avoid }));
  return { people, startDate, days, items, missing, buyElsewhere };
}
