// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/lib/dateLA", () => ({ todayLA: () => "2027-01-04" }));
let residents = [];
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: async (fn) => fn === "menu_cycle_get"
    ? { data: { can_edit: false,
        slots: [{ day_no: 1, meal_type: "breakfast", slot_no: 1, label: "Eggs", recipe_id: "e" }],
        recipes: [{ id: "e", name: "Eggs", steps: ["Whisk"], allergens: ["egg"], swaps: { vegan: "Use tofu." },
          ingredients: [{ item: "eggs", qty: 2, unit: "each" }] }] }, error: null }
    : residents === null ? { data: null, error: { message: "Not allowed for this home" } } : { data: residents, error: null } },
}));
import HomeCookScreen from "@/components/carehome/HomeCookScreen";

let container; let root;
beforeEach(() => { container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
const flush = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const show = async () => { await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><HomeCookScreen facilityId="f1" /></QueryClientProvider>); }); await flush(); };

describe("HomeCookScreen", () => {
  it("shows headcount by diet, allergy warning, swaps and the shopping list", async () => {
    residents = [
      { id: "a", first_name: "Ann", last_name: "A", room_number: "1", diet_types: ["vegan"], food_allergies: ["egg"] },
      { id: "b", first_name: "Bo", last_name: "B", room_number: "2" },
    ];
    await show();
    expect(container.querySelector("[data-testid=headcount]").textContent).toContain("2 residents");
    expect(container.querySelector("[data-testid=headcount]").textContent).toContain("Vegan: 1");
    expect(container.querySelector("[data-testid=allergy-warning]").textContent).toContain("Ann");
    expect(container.querySelector("[data-testid=shopping-list]").textContent).toContain("eggs: 4 each");
    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Eggs");
    await act(async () => { btn.click(); });
    expect(container.querySelector("[data-testid=cook-recipe]").textContent).toContain("Use tofu.");
  });
  it("a move-in changes the headcount and the list", async () => {
    residents = [{ id: "a", first_name: "Ann", last_name: "A", room_number: "1" }, { id: "b", first_name: "Bo", last_name: "B", room_number: "2" }, { id: "c", first_name: "Cy", last_name: "C", room_number: "3", diet_types: ["halal"] }];
    await show();
    expect(container.querySelector("[data-testid=headcount]").textContent).toContain("Halal: 1");
    expect(container.querySelector("[data-testid=shopping-list]").textContent).toContain("eggs: 6 each");
  });
  it("shows nothing when the residents cannot be read", async () => {
    residents = null;
    await show();
    expect(container.querySelector("[data-testid=home-cook-screen]")).toBeNull();
  });
});
