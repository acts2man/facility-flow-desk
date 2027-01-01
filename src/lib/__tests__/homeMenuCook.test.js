import { describe, it, expect } from "vitest";
import { dietsOf, headcountByDiet, allergyWarnings, dayPlan, shoppingList } from "@/lib/homeMenuCook";
import { MENU_ANCHOR_DATE, addDays, cycleDayFor } from "@/lib/homeMenu";

const R = (id, o = {}) => ({ id, first_name: id, last_name: "X", room_number: "1", ...o });
const menu = {
  slots: [
    { day_no: 1, meal_type: "breakfast", slot_no: 1, label: "Eggs", recipe_id: "e" },
    { day_no: 1, meal_type: "lunch", slot_no: 1, label: "Sandwich", recipe_id: null },
    { day_no: 2, meal_type: "breakfast", slot_no: 1, label: "Eggs again", recipe_id: "e" },
  ],
  recipes: [{ id: "e", name: "Eggs", steps: ["a"], allergens: ["egg", "milk"], swaps: { vegan: "no eggs" },
    ingredients: [{ item: "eggs", qty: 2, unit: "each" }, { item: "butter", qty: 0.5, unit: "tsp" }] }],
};

describe("home menu cook rules", () => {
  it("counts diets, several per resident, blank = regular", () => {
    expect(dietsOf(R("a"))).toEqual(["regular"]);
    expect(dietsOf(R("a", { diet_type: "halal" }))).toEqual(["halal"]);
    const hc = headcountByDiet([R("a"), R("b", { diet_types: ["renal", "diabetic"], food_texture: "soft" }), R("c", { diet_types: ["vegan"] })]);
    expect(hc).toEqual({ total: 3, byDiet: { regular: 1, renal: 1, diabetic: 1, vegan: 1 }, byTexture: { soft: 1 } });
  });
  it("warns on a listed allergy or one in the free-text note", () => {
    const w = allergyWarnings(menu.recipes[0], [R("a", { food_allergies: ["Eggs"] }), R("b", { allergies_text: "allergic to MILK" }), R("c", { food_allergies: ["peanut"] })]);
    expect(w.map((x) => x.resident.id)).toEqual(["a", "b"]);
    expect(allergyWarnings({ allergens: [] }, [R("a", { food_allergies: ["egg"] })])).toEqual([]);
  });
  it("plans a day from the shared anchor", () => {
    expect(cycleDayFor(MENU_ANCHOR_DATE, MENU_ANCHOR_DATE)).toBe(1);
    const p = dayPlan(menu, MENU_ANCHOR_DATE, [R("a")]);
    expect(p.day).toBe(1);
    expect(p.meals.find((m) => m.meal.value === "breakfast").slots[0].recipe.name).toBe("Eggs");
    expect(dayPlan(menu, addDays(MENU_ANCHOR_DATE, 14), [R("a")]).day).toBe(1);
  });
  it("shopping list scales with headcount, so a move-in or discharge changes it", () => {
    const two = shoppingList(menu, [R("a"), R("b")], MENU_ANCHOR_DATE, 7);
    const three = shoppingList(menu, [R("a"), R("b"), R("c")], MENU_ANCHOR_DATE, 7);
    const eggs = (l) => l.items.find((i) => i.item === "eggs").qty;
    expect(eggs(two)).toBe(8); // 2 breakfasts x 2 each x 2 people
    expect(eggs(three)).toBe(12);
    expect(three.items.find((i) => i.item === "butter").qty).toBe(3);
    expect(two.missing).toHaveLength(1);
    expect(shoppingList(menu, [], MENU_ANCHOR_DATE, 7).items.every((i) => i.qty === 0)).toBe(true);
  });
  it("lists buy-elsewhere notes", () => {
    const l = shoppingList(menu, [R("a", { diet_store_avoid: "no Walmart brands" })], MENU_ANCHOR_DATE, 1);
    expect(l.buyElsewhere[0].note).toBe("no Walmart brands");
  });
});
