import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";
import HomeDietList from "@/components/carehome/HomeDietList";
import HomeShutoffs from "@/components/carehome/HomeShutoffs";
import HomeRooms from "@/components/carehome/HomeRooms";
import HomeSketches from "@/components/carehome/HomeSketches";

const ROOM_LABEL = { private: "Private", shared_male: "Shared (men)", shared_female: "Shared (women)" };
export const ROOM_LEVELS = [
  { value: "bedridden", label: "Bedridden" },
  { value: "ambulatory", label: "Ambulatory" },
  { value: "non_ambulatory", label: "Non-ambulatory" },
];

/** A room is ONE of bedridden / ambulatory / non-ambulatory. Before the database change lands, derive it from the old settings. */
export function roomLevel(room) {
  if (room?.room_level) return room.room_level;
  if (room?.care_kind === "bedridden") return "bedridden";
  return room?.mobility || "";
}

// Home setup: the room counts the walkthrough bars are built from, whether the house has a hospice waiver, and for each
// bedroom whether it is bedridden, ambulatory or non-ambulatory (one answer, never two).
// Read and saved through home_setup_read / home_setup_save_levels (the database decides who may see or change a home).
export default function HomeSetupTab({ facilityId }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-setup", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const { data: res, error: err } = await supabase.rpc("home_setup_read", { p_facility_id: facilityId });
      if (err) throw err;
      return res;
    },
  });
  const [form, setForm] = useState(null);
  const [baseline, setBaseline] = useState(null); // what the database holds, to tell whether there is anything unsaved
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!data) return;
    const fresh = {
      bathrooms: data.bathrooms ?? "", living_rooms: data.living_rooms ?? "", staff_rooms: data.staff_rooms ?? "",
      hospice_waiver: data.hospice_waiver ?? "",
      levels: Object.fromEntries((data.rooms || []).map((r) => [r.id, roomLevel(r)])),
      other_notes: data.other_notes ?? "",
    };
    setForm(fresh); setBaseline(JSON.stringify(fresh));
  }, [data]);
  const dirty = !!form && baseline !== null && JSON.stringify(form) !== baseline;
  // Typed answers that were never saved are lost when the page closes or reloads: ask first.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (error) return <p className="text-sm text-muted-foreground">Home setup is not available for your role at this home.</p>;
  if (!form) return null;
  const num = (v) => (v === "" ? null : Number(v));
  const save = async () => {
    setSaving(true); setMsg("");
    const levels = Object.fromEntries(Object.entries(form.levels).filter(([, v]) => v));
    let { error: err } = await supabase.rpc("home_setup_save_levels", {
      p_facility_id: facilityId, p_bathrooms: num(form.bathrooms), p_living_rooms: num(form.living_rooms),
      p_staff_rooms: num(form.staff_rooms), p_hospice_waiver: form.hospice_waiver, p_room_levels: levels, p_other_notes: form.other_notes,
    });
    // Before the database change is applied the new save does not exist yet: save the counts, notes and room settings the old way.
    if (err?.code === "PGRST202") {
      const kinds = Object.fromEntries(Object.entries(levels).filter(([, v]) => v === "bedridden"));
      const mobility = Object.fromEntries(Object.entries(levels).map(([id, v]) => [id, v === "bedridden" ? "non_ambulatory" : v]));
      ({ error: err } = await supabase.rpc("home_setup_save", {
        p_facility_id: facilityId, p_bathrooms: num(form.bathrooms), p_living_rooms: num(form.living_rooms),
        p_staff_rooms: num(form.staff_rooms), p_room_kinds: kinds, p_other_notes: form.other_notes, p_room_mobility: mobility,
      }));
    }
    setSaving(false);
    if (err) { setMsg(`Could not save. Nothing was changed. (${err.message || "unknown error"})`); return; }
    setMsg("Saved.");
    qc.invalidateQueries({ queryKey: ["home-setup", facilityId] });
  };
  const setLevel = (id, v) => setForm((f) => ({ ...f, levels: { ...f.levels, [id]: v } }));
  const field = (key, label) => (
    <label className="text-sm flex flex-col gap-1">{label}
      <Input type="number" min="0" placeholder="Number" className="w-24" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );
  return (
    <div className="space-y-4">
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Home setup</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        <div className="flex flex-wrap gap-4">{field("bathrooms", "How many bathrooms?")}{field("living_rooms", "How many living rooms?")}{field("staff_rooms", "How many caregiver rooms?")}</div>
        <p className="text-xs text-muted-foreground -mt-2">Type a number in each box. Use 0 if the home has none.</p>
        <label className="text-sm flex flex-col gap-1">Does this house have a hospice waiver?
          <select aria-label="Hospice waiver" className="border rounded px-2 py-1 text-sm bg-background w-48" value={form.hospice_waiver}
            onChange={(e) => setForm({ ...form, hospice_waiver: e.target.value })}>
            <option value="">Not answered</option><option value="yes">Yes</option><option value="no">No</option>
          </select>
        </label>
        <div>
          <p className="text-sm font-medium mb-1">Bedrooms ({(data.rooms || []).length}) - pick Bedridden, Ambulatory or Non-ambulatory for every room (one answer per room)</p>
          {(data.rooms || []).length === 0 && <p className="text-sm text-muted-foreground">No bedrooms are set up for this home yet.</p>}
          {(data.rooms || []).map((r) => (
            <label key={r.id} className="flex flex-wrap items-center gap-2 text-sm py-1" data-testid="home-setup-room">
              <span>Room {r.room_number} <span className="text-muted-foreground">({ROOM_LABEL[r.room_type] || r.room_type}, {r.capacity} bed{r.capacity === 1 ? "" : "s"})</span></span>
              <select aria-label={`Room ${r.room_number} setting`} className="border rounded px-2 py-1 text-sm bg-background"
                value={form.levels[r.id] || ""} onChange={(e) => setLevel(r.id, e.target.value)}>
                <option value="">Not set</option>
                {ROOM_LEVELS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ))}
        </div>
        <HomeDietList facilityId={facilityId} />
        <label className="text-sm flex flex-col gap-1">Other notes about this home (anything unique we should know)
          <textarea className="border rounded px-2 py-1 text-sm bg-background min-h-[70px]" maxLength={2000} value={form.other_notes} onChange={(e) => setForm({ ...form, other_notes: e.target.value })} />
        </label>
        <div className="sticky bottom-0 z-10 -mx-4 px-4 py-2 border-t bg-background flex flex-wrap items-center gap-3" data-testid="home-setup-save-bar">
          <Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          {dirty && !saving && <span className="text-sm font-medium text-amber-700" role="status">You have changes that are not saved yet. Press Save.</span>}
          {msg && <span className={`text-sm ${msg.startsWith("Could not") ? "text-red-600 font-medium" : "text-muted-foreground"}`} role="status">{msg}</span>}
        </div>
      </CardContent>
    </Card>
    <HomeRooms facilityId={facilityId} />
    <HomeSketches facilityId={facilityId} />
    <HomeShutoffs facilityId={facilityId} />
    </div>
  );
}
