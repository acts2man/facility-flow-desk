import React from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { normalizeMenu, addDays } from "@/lib/homeMenu";
import { todayLA } from "@/lib/dateLA";
import { DIET_LABELS, dayPlan, shoppingList } from "@/lib/homeMenuCook";

// Cook screen + weekly shopping list for one home. Everything is read live: who is in the home today (home_diet_list)
// and the same 14-day menu every home uses (menu_cycle_get). Shows nothing while the menu is a draft or the reads fail.
export default function HomeCookScreen({ facilityId }) {
  const [offset, setOffset] = React.useState(0);
  const [openRecipe, setOpenRecipe] = React.useState(null);
  const { data: menu } = useQuery({
    queryKey: ["home-menu-cycle"],
    queryFn: async () => {
      const { data: res, error } = await supabase.rpc("menu_cycle_get");
      if (error) throw error;
      return normalizeMenu(res);
    },
    retry: false,
  });
  const { data: residents } = useQuery({
    queryKey: ["home-diet-list", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("home_diet_list", { p_facility_id: facilityId });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    retry: false,
  });
  if (!menu || !menu.slots.length || !residents) return null;

  const date = addDays(todayLA(), offset);
  const plan = dayPlan(menu, date, residents);
  const list = shoppingList(menu, residents, todayLA(), 7);
  const diets = Object.entries(plan.headcount.byDiet);

  return (
    <div className="mb-6 space-y-3" data-testid="home-cook-screen">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Cook screen</h3>
        <button type="button" onClick={() => setOffset(offset - 1)}>Earlier day</button>
        <span className="text-sm">{date}{offset === 0 ? " (today)" : ""} - menu day {plan.day}</span>
        <button type="button" onClick={() => setOffset(offset + 1)}>Later day</button>
      </div>
      <p className="text-sm" data-testid="headcount">
        {plan.headcount.total} residents in this home now.{" "}
        {diets.map(([d, n]) => `${DIET_LABELS[d] || d}: ${n}`).join(", ")}
        {Object.keys(plan.headcount.byTexture).length > 0 && (
          <> Texture: {Object.entries(plan.headcount.byTexture).map(([t, n]) => `${t} ${n}`).join(", ")}.</>
        )}
      </p>
      {plan.meals.map(({ meal, slots }) => (
        <div key={meal.value} className="rounded border p-2 text-sm">
          <div className="font-medium">{meal.label}</div>
          {slots.length === 0 && <div className="text-muted-foreground">Nothing planned.</div>}
          {slots.map(({ slot, recipe, warnings }) => (
            <div key={slot.slot_no} className="mt-1">
              {recipe ? (
                <button type="button" className="underline decoration-dotted" onClick={() => setOpenRecipe(recipe)}>{slot.label}</button>
              ) : <span>{slot.label}</span>}
              {warnings.map((w) => (
                <div key={w.resident.id} className="text-red-600" data-testid="allergy-warning">
                  Allergy: {w.resident.first_name} {w.resident.last_name} (room {w.resident.room_number}) - {w.allergens.join(", ")}
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
      {openRecipe && (
        <div className="rounded border p-3 text-sm space-y-2" data-testid="cook-recipe">
          <div className="flex justify-between"><strong>{openRecipe.name}</strong>
            <button type="button" onClick={() => setOpenRecipe(null)}>Close</button></div>
          <ol className="list-decimal ml-5">{openRecipe.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {diets.filter(([d]) => d !== "regular" && openRecipe.swaps?.[d]).map(([d, n]) => (
            <div key={d}><strong>{DIET_LABELS[d]} ({n}):</strong> {openRecipe.swaps[d]}</div>
          ))}
          {openRecipe.video_url && <a className="underline" href={openRecipe.video_url} target="_blank" rel="noreferrer">Watch the video</a>}
        </div>
      )}
      <div className="rounded border p-2 text-sm" data-testid="shopping-list">
        <div className="font-medium">Shopping list, next 7 days, for {list.people} residents</div>
        <ul className="ml-4 list-disc">
          {list.items.map((i) => <li key={`${i.item}|${i.unit}`}>{i.item}: {i.qty} {i.unit}</li>)}
        </ul>
        {list.missing.length > 0 && (
          <p className="text-muted-foreground mt-1">{list.missing.length} planned meal(s) have no recipe yet, so their items are not on this list.</p>
        )}
        {list.buyElsewhere.map((b) => (
          <p key={b.resident.id}>Buy elsewhere for {b.resident.first_name} {b.resident.last_name}: {b.note}</p>
        ))}
      </div>
    </div>
  );
}
