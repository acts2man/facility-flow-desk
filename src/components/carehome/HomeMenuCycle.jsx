import React from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { MEAL_TYPES, slotsByDay, normalizeMenu } from "@/lib/homeMenu";

// The same 14-day cycle menu for every home (read-only here). Returns null while loading or when the
// database function is not applied yet, so the Meals tab keeps working exactly as before.
export default function HomeMenuCycle() {
  const { data } = useQuery({
    queryKey: ["home-menu-cycle"],
    queryFn: async () => {
      const { data: res, error } = await supabase.rpc("menu_cycle_get");
      if (error) throw error;
      return normalizeMenu(res);
    },
    retry: false,
  });
  const [open, setOpen] = React.useState(null);
  if (!data || data.slots.length === 0) return null;
  const byDay = slotsByDay(data.slots);
  const recipeById = Object.fromEntries(data.recipes.map((r) => [r.id, r]));

  const week = (start) => (
    <table className="w-full text-sm border-collapse">
      <thead>
        <tr className="text-left text-muted-foreground">
          <th className="p-1 w-12">Day</th>
          {MEAL_TYPES.map((m) => <th key={m.value} className="p-1">{m.label}</th>)}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: 7 }, (_, i) => start + i).map((day) => (
          <tr key={day} className="border-t align-top">
            <td className="p-1 font-medium">{day}</td>
            {MEAL_TYPES.map((m) => {
              return (
                <td key={m.value} className="p-1">
                  {(byDay[day]?.[m.value] || []).map((slot) => {
                    const recipe = slot.recipe_id ? recipeById[slot.recipe_id] : null;
                    return recipe ? (
                      <div key={slot.slot_no}><button type="button" className="text-left underline decoration-dotted"
                        onClick={() => setOpen(recipe)}>{slot.label}</button></div>
                    ) : <div key={slot.slot_no}>{slot.label}</div>;
                  })}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="mb-6 space-y-3" data-testid="home-menu-cycle">
      <h3 className="font-semibold">14-day menu (same in every home)</h3>
      <p className="text-xs text-muted-foreground">Week 1 repeats as week 3, week 2 as week 4. Tap a meal with a recipe to see the steps.</p>
      <div className="font-medium text-sm">Week 1</div>{week(1)}
      <div className="font-medium text-sm">Week 2</div>{week(8)}
      {open && (
        <div className="rounded border p-3 text-sm space-y-2" data-testid="recipe-detail">
          <div className="flex justify-between"><strong>{open.name}</strong>
            <button type="button" onClick={() => setOpen(null)}>Close</button></div>
          <ol className="list-decimal ml-5">{open.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {open.video_url && <a className="underline" href={open.video_url} target="_blank" rel="noreferrer">Watch the video</a>}
        </div>
      )}
    </div>
  );
}
