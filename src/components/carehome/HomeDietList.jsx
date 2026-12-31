import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { canWriteBillingData } from "@/lib/permissions";
import { textureAlert, DIET_TYPES, DIET_REASONS, DIET_EXTRAS, FOOD_TEXTURES, parseAllergies, dietNeedsOrderDate, dietsMissingReason, dietTypesOf, dietReasonFor, toggleDiet, reasonsForTypes } from "@/lib/residentDiet";

// Record only: whether a special diet is charged and how much. Saves to its own table; it creates or changes no charge or invoice.
function ChargeNote({ r, facilityId, charge }) {
  const qc = useQueryClient();
  const [billed, setBilled] = useState(!!charge?.billed);
  const [amount, setAmount] = useState(charge?.amount ?? "");
  const [note, setNote] = useState(charge?.note || "");
  const [msg, setMsg] = useState("");
  const save = async () => {
    setMsg("");
    const { error } = await supabase.rpc("diet_charge_note_save", { p_facility_id: facilityId, p_resident_id: r.id, p_billed: billed, p_amount: billed && amount !== "" ? Number(amount) : null, p_note: note });
    if (error) { setMsg("Could not save the note."); return; }
    setMsg("Note saved."); qc.invalidateQueries({ queryKey: ["home-diet-charge", facilityId] });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm border-t pt-2" data-testid="diet-charge-note">
      <label className="flex items-center gap-1"><input type="checkbox" aria-label={`${r.first_name} diet is charged`} checked={billed} onChange={(e) => setBilled(e.target.checked)} />Diet is charged</label>
      {billed && <Input type="number" min="0" step="0.01" className="w-28 h-8" placeholder="$ per month" aria-label={`${r.first_name} diet charge amount`} value={amount} onChange={(e) => setAmount(e.target.value)} />}
      <Input className="w-64 h-8" maxLength={500} placeholder="Note (optional)" aria-label={`${r.first_name} diet charge note`} value={note} onChange={(e) => setNote(e.target.value)} />
      <Button size="sm" variant="outline" onClick={save}>Save note</Button>
      <span className="text-xs text-muted-foreground">Record only - this does not add or change any charge.</span>
      {msg && <span className="text-xs">{msg}</span>}
    </div>
  );
}

function DietRow({ r, facilityId, onSaved, charge, canCharge }) {
  const [f, setF] = useState({
    diet_types: dietTypesOf(r), diet_reasons: Object.fromEntries(dietTypesOf(r).map((d) => [d, dietReasonFor(r, d)]).filter(([, v]) => v)),
    diet_reason: r.diet_reason || "", extras: r.diet_extras || [], other_text: r.diet_other_text || "", store_avoid: r.diet_store_avoid || "", food_texture: r.food_texture || "",
    allergies: (r.food_allergies || []).join(", "), note: r.diet_note || "", order_date: r.diet_order_date || "",
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const needsDate = dietNeedsOrderDate(f);
  const save = async () => {
    if (dietsMissingReason(f).length) { setMsg("Pick why for each special diet: doctor ordered, religious or personal choice."); return; }
    if (needsDate && !f.order_date) { setMsg("Enter the date of the doctor's order first."); return; }
    setBusy(true); setMsg("");
    const { error } = await supabase.rpc("home_diet_save", {
      p_facility_id: facilityId, p_resident_id: r.id, p_diet_type: f.diet_types[0] || "", p_diet_reason: f.diet_reason, p_diet_types: f.diet_types, p_diet_reasons: reasonsForTypes(f.diet_types, f.diet_reasons), p_diet_extras: f.extras, p_diet_other_text: f.other_text, p_diet_store_avoid: f.store_avoid, p_food_texture: f.food_texture,
      p_food_allergies: parseAllergies(f.allergies), p_diet_note: f.note, p_order_date: f.order_date || null,
    });
    setBusy(false);
    if (error) { setMsg("Could not save. Nothing was changed."); return; }
    setMsg("Saved."); onSaved();
  };
  const sel = "border rounded px-2 py-1 text-sm bg-background";
  return (
    <div className="border rounded-md p-2 space-y-2" data-testid="home-diet-row">
      <p className="text-sm font-medium">{r.first_name} {r.last_name} <span className="text-muted-foreground font-normal">Room {r.room_number}</span></p>
      {textureAlert(f.food_texture) && <p data-testid="texture-alert" className="rounded bg-red-600 text-white text-sm font-extrabold px-2 py-1">{textureAlert(f.food_texture)}</p>}
      {r.allergies_text && <p className="text-xs text-muted-foreground">Allergies on the resident record: {r.allergies_text}</p>}
      <div className="flex flex-wrap gap-2 items-center">
        <select aria-label={`${r.first_name} texture`} className={sel} value={f.food_texture} onChange={(e) => setF({ ...f, food_texture: e.target.value })}>
          <option value="">Food texture (not set)</option>{FOOD_TEXTURES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {needsDate && (
          <label className="text-xs flex items-center gap-1">Doctor's order date
            <Input type="date" className="w-40 h-8" value={f.order_date} onChange={(e) => setF({ ...f, order_date: e.target.value })} />
          </label>
        )}
      </div>
      <div className="space-y-1" role="group" aria-label={`${r.first_name} diets`}>
        <p className="text-xs text-muted-foreground">Diets (tick every one that applies)</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {DIET_TYPES.map(([v, l]) => (
            <label key={v} className="flex items-center gap-1">
              <input type="checkbox" aria-label={`${r.first_name} diet ${l}`} checked={f.diet_types.includes(v)}
                onChange={(e) => { const types = toggleDiet(f.diet_types, v, e.target.checked); setF({ ...f, diet_types: types, diet_reasons: reasonsForTypes(types, f.diet_reasons) }); }} />{l}
            </label>
          ))}
        </div>
        {f.diet_types.filter((d) => d !== "regular").map((d) => (
          <label key={d} className="text-xs flex items-center gap-2">
            <span className="w-32">{DIET_TYPES.find(([v]) => v === d)?.[1]}: why</span>
            <select aria-label={`${r.first_name} ${d} reason`} className={sel} value={f.diet_reasons[d] || ""}
              onChange={(e) => setF({ ...f, diet_reasons: { ...f.diet_reasons, [d]: e.target.value } })}>
              <option value="">Why (not set)</option>{DIET_REASONS.map(([rv, rl]) => <option key={rv} value={rv}>{rl}</option>)}
            </select>
          </label>
        ))}
        {f.diet_types.filter((d) => d !== "regular").length === 0 && f.food_texture && f.food_texture !== "regular" && (
          <label className="text-xs flex items-center gap-2"><span>Texture: why</span>
            <select aria-label={`${r.first_name} diet reason`} className={sel} value={f.diet_reason} onChange={(e) => setF({ ...f, diet_reason: e.target.value })}>
              <option value="">Why (not set)</option>{DIET_REASONS.map(([rv, rl]) => <option key={rv} value={rv}>{rl}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="flex flex-wrap gap-4 items-center text-sm">
        {DIET_EXTRAS.map(([v, l]) => (
          <label key={v} className="flex items-center gap-1">
            <input type="checkbox" aria-label={`${r.first_name} ${l}`} checked={f.extras.includes(v)}
              onChange={(e) => setF({ ...f, extras: e.target.checked ? [...f.extras, v] : f.extras.filter((x) => x !== v) })} />{l}
          </label>
        ))}
        {(f.extras.includes("other") || f.diet_types.includes("other")) && <Input className="w-64 h-8" maxLength={300} placeholder="What is the other diet?" aria-label={`${r.first_name} other diet`} value={f.other_text} onChange={(e) => setF({ ...f, other_text: e.target.value })} />}
        <Input className="w-64 h-8" maxLength={100} placeholder="Won't eat food from (store, optional)" aria-label={`${r.first_name} store to avoid`} value={f.store_avoid} onChange={(e) => setF({ ...f, store_avoid: e.target.value })} />
      </div>
      <Input placeholder="Food allergies, separated by commas (e.g. peanuts, shellfish)" aria-label={`${r.first_name} food allergies`} value={f.allergies} onChange={(e) => setF({ ...f, allergies: e.target.value })} />
      <Input placeholder="Short diet note (optional)" maxLength={500} aria-label={`${r.first_name} diet note`} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      {canCharge && <ChargeNote r={r} facilityId={facilityId} charge={charge} />}
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={save} disabled={busy}>{busy ? "Saving..." : "Save"}</Button>
        {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
      </div>
    </div>
  );
}

// Home Setup: each resident's diet, food texture and food allergies. Feeds the home menus (cook screen, headcounts) later.
export default function HomeDietList({ facilityId }) {
  const qc = useQueryClient();
  const { actualFunctionalRole } = useAuth();
  const canCharge = canWriteBillingData(actualFunctionalRole);
  const { data: charges = [] } = useQuery({
    queryKey: ["home-diet-charge", facilityId], enabled: !!facilityId && canCharge,
    queryFn: async () => {
      const { data: res, error: err } = await supabase.rpc("diet_charge_note_list", { p_facility_id: facilityId });
      if (err) return [];
      return Array.isArray(res) ? res : [];
    },
  });
  const chargeById = Object.fromEntries(charges.map((c) => [c.resident_id, c]));
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-diet", facilityId], enabled: !!facilityId,
    queryFn: async () => {
      const { data: res, error: err } = await supabase.rpc("home_diet_list", { p_facility_id: facilityId });
      if (err) throw err;
      return Array.isArray(res) ? res : [];
    },
  });
  if (isLoading) return null;
  if (error) return null; // the database function is not applied yet, or this login may not see this home
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Resident diets ({data.length}) - pick each resident's diet and food texture, and list food allergies</p>
      {data.length === 0 && <p className="text-sm text-muted-foreground">No residents are placed in this home right now.</p>}
      {data.map((r) => <DietRow key={`${r.id}-${r.diet_updated_at || ""}-${chargeById[r.id]?.billed ? 1 : 0}`} r={r} charge={chargeById[r.id]} canCharge={canCharge} facilityId={facilityId} onSaved={() => qc.invalidateQueries({ queryKey: ["home-diet", facilityId] })} />)}
    </div>
  );
}
