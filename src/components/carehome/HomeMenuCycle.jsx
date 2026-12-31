import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(null);
  const [editing, setEditing] = React.useState(null); // "day|meal|slot"
  const [text, setText] = React.useState("");
  const [video, setVideo] = React.useState("");
  const [msg, setMsg] = React.useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["home-menu-cycle"] });
  const saveSlot = async (slot) => {
    setMsg("");
    const { error } = await supabase.rpc("menu_slot_save", { p_day_no: slot.day_no, p_meal_type: slot.meal_type, p_label: text, p_recipe_id: slot.recipe_id || null, p_slot_no: slot.slot_no || 1 });
    if (error) { setMsg(error.message || "Could not save."); return; }
    setEditing(null); refresh();
  };
  const saveVideo = async (r) => {
    setMsg("");
    const { error } = await supabase.rpc("menu_recipe_save", { p_id: r.id, p_name: r.name, p_meal_type: r.meal_type, p_steps: r.steps, p_video_url: video, p_ingredients: r.ingredients, p_swaps: r.swaps, p_allergens: r.allergens, p_is_active: true });
    if (error) { setMsg(error.message || "Could not save the video link."); return; }
    setOpen({ ...r, video_url: video.trim() || null }); refresh();
  };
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
                    const k = `${slot.day_no}|${slot.meal_type}|${slot.slot_no}`;
                    if (data.canEdit && editing === k) {
                      return (
                        <div key={slot.slot_no} className="flex gap-1">
                          <input className="border rounded px-1 w-full" value={text} onChange={(e) => setText(e.target.value)} />
                          <button type="button" className="underline" onClick={() => saveSlot(slot)}>Save</button>
                          <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      );
                    }
                    return recipe ? (
                      <div key={slot.slot_no}><button type="button" className="text-left underline decoration-dotted"
                        onClick={() => { setOpen(recipe); setVideo(recipe.video_url || ""); }}>{slot.label}</button>
                        {data.canEdit && <button type="button" className="ml-1 text-xs text-muted-foreground" onClick={() => { setEditing(k); setText(slot.label); }}>Edit</button>}</div>
                    ) : <div key={slot.slot_no}>{slot.label}
                        {data.canEdit && <button type="button" className="ml-1 text-xs text-muted-foreground" onClick={() => { setEditing(k); setText(slot.label); }}>Edit</button>}</div>;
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
      {msg && <p className="text-sm text-red-600">{msg}</p>}
      <div className="font-medium text-sm">Week 1</div>{week(1)}
      <div className="font-medium text-sm">Week 2</div>{week(8)}
      {open && (
        <div className="rounded border p-3 text-sm space-y-2" data-testid="recipe-detail">
          <div className="flex justify-between"><strong>{open.name}</strong>
            <button type="button" onClick={() => setOpen(null)}>Close</button></div>
          <ol className="list-decimal ml-5">{open.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {data.canEdit && (
            <div className="flex gap-1 items-center">
              <input className="border rounded px-1 w-full" placeholder="Video link (https://...)" value={video} onChange={(e) => setVideo(e.target.value)} />
              <button type="button" className="underline" onClick={() => saveVideo(open)}>Save link</button>
            </div>
          )}
          {open.video_url && <a className="underline" href={open.video_url} target="_blank" rel="noreferrer">Watch the video</a>}
        </div>
      )}
    </div>
  );
}
