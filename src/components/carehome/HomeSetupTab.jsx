import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";
import HomeDietList from "@/components/carehome/HomeDietList";
import HomeShutoffs from "@/components/carehome/HomeShutoffs";

const ROOM_LABEL = { private: "Private", shared_male: "Shared (men)", shared_female: "Shared (women)" };

/** A bedridden room is always non-ambulatory (the database stores it that way too). */
export function roomMobility(kind, mobility) {
  return kind === "bedridden" ? "non_ambulatory" : mobility || "";
}

// Home setup: the room counts the walkthrough bars are built from, which bedrooms are hospice or bedridden rooms,
// and which are ambulatory or non-ambulatory.
// Read and saved through home_setup_read / home_setup_save (the database decides who may see or change a home).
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
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!data) return;
    setForm({
      bathrooms: data.bathrooms ?? "", living_rooms: data.living_rooms ?? "", staff_rooms: data.staff_rooms ?? "",
      kinds: Object.fromEntries((data.rooms || []).map((r) => [r.id, r.care_kind || (r.hospice_bedridden ? "hospice" : "")])),
      mobility: Object.fromEntries((data.rooms || []).map((r) => [r.id, r.mobility || ""])),
      other_notes: data.other_notes ?? "",
    });
  }, [data]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (error) return <p className="text-sm text-muted-foreground">Home setup is not available for your role at this home.</p>;
  if (!form) return null;
  const num = (v) => (v === "" ? null : Number(v));
  const save = async () => {
    setSaving(true); setMsg("");
    const base = {
      p_facility_id: facilityId, p_bathrooms: num(form.bathrooms), p_living_rooms: num(form.living_rooms),
      p_staff_rooms: num(form.staff_rooms),
      p_room_kinds: Object.fromEntries(Object.entries(form.kinds).filter(([, k]) => k)), p_other_notes: form.other_notes,
    };
    const mobility = Object.fromEntries(Object.keys(form.kinds).map((id) => [id, roomMobility(form.kinds[id], form.mobility[id])]).filter(([, m]) => m));
    let { error: err } = await supabase.rpc("home_setup_save", { ...base, p_room_mobility: mobility });
    // Before the database change is applied the seven-argument save does not exist yet: save everything else.
    if (err?.code === "PGRST202") ({ error: err } = await supabase.rpc("home_setup_save", base));
    setSaving(false);
    if (err) { setMsg("Could not save. Nothing was changed."); return; }
    setMsg("Saved.");
    qc.invalidateQueries({ queryKey: ["home-setup", facilityId] });
  };
  const setKind = (id, k) => setForm((f) => ({ ...f, kinds: { ...f.kinds, [id]: k } }));
  const setMobility = (id, m) => setForm((f) => ({ ...f, mobility: { ...f.mobility, [id]: m } }));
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
        <div>
          <p className="text-sm font-medium mb-1">Bedrooms ({(data.rooms || []).length}) - if a room is a hospice room or a bedridden room, pick which one (leave it on "Regular" otherwise), and pick Ambulatory or Non-ambulatory for every room</p>
          {(data.rooms || []).length === 0 && <p className="text-sm text-muted-foreground">No bedrooms are set up for this home yet.</p>}
          {(data.rooms || []).map((r) => (
            <label key={r.id} className="flex flex-wrap items-center gap-2 text-sm py-1" data-testid="home-setup-room">
              <span>Room {r.room_number} <span className="text-muted-foreground">({ROOM_LABEL[r.room_type] || r.room_type}, {r.capacity} bed{r.capacity === 1 ? "" : "s"})</span></span>
              <select className="border rounded px-2 py-1 text-sm bg-background" value={form.kinds[r.id] || ""} onChange={(e) => setKind(r.id, e.target.value)}>
                <option value="">Regular</option><option value="hospice">Hospice room</option><option value="bedridden">Bedridden room</option>
              </select>
              <select aria-label={`Room ${r.room_number} ambulatory`} className="border rounded px-2 py-1 text-sm bg-background"
                value={roomMobility(form.kinds[r.id], form.mobility[r.id])} disabled={form.kinds[r.id] === "bedridden"}
                onChange={(e) => setMobility(r.id, e.target.value)}>
                <option value="">Ambulatory? (not set)</option><option value="ambulatory">Ambulatory</option><option value="non_ambulatory">Non-ambulatory</option>
              </select>
            </label>
          ))}
        </div>
        <HomeDietList facilityId={facilityId} />
        <label className="text-sm flex flex-col gap-1">Other notes about this home (anything unique we should know)
          <textarea className="border rounded px-2 py-1 text-sm bg-background min-h-[70px]" maxLength={2000} value={form.other_notes} onChange={(e) => setForm({ ...form, other_notes: e.target.value })} />
        </label>
        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
        </div>
      </CardContent>
    </Card>
    <HomeShutoffs facilityId={facilityId} />
    </div>
  );
}
