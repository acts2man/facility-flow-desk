import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";

const ROOM_LABEL = { private: "Private", shared_male: "Shared (men)", shared_female: "Shared (women)" };

// Home setup: the room counts the walkthrough bars are built from, and which bedrooms are hospice or bedridden rooms.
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
      hospice: new Set((data.rooms || []).filter((r) => r.hospice_bedridden).map((r) => r.id)),
    });
  }, [data]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (error) return <p className="text-sm text-muted-foreground">Home setup is not available for your role at this home.</p>;
  if (!form) return null;
  const num = (v) => (v === "" ? null : Number(v));
  const save = async () => {
    setSaving(true); setMsg("");
    const { error: err } = await supabase.rpc("home_setup_save", {
      p_facility_id: facilityId, p_bathrooms: num(form.bathrooms), p_living_rooms: num(form.living_rooms),
      p_staff_rooms: num(form.staff_rooms), p_hospice_room_ids: [...form.hospice],
    });
    setSaving(false);
    if (err) { setMsg("Could not save. Nothing was changed."); return; }
    setMsg("Saved.");
    qc.invalidateQueries({ queryKey: ["home-setup", facilityId] });
  };
  const toggle = (id) => setForm((f) => { const s = new Set(f.hospice); s.has(id) ? s.delete(id) : s.add(id); return { ...f, hospice: s }; });
  const field = (key, label) => (
    <label className="text-sm flex flex-col gap-1">{label}
      <Input type="number" min="0" className="w-24" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );
  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Home setup</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        <div className="flex flex-wrap gap-4">{field("bathrooms", "Bathrooms")}{field("living_rooms", "Living rooms")}{field("staff_rooms", "Staff rooms")}</div>
        <div>
          <p className="text-sm font-medium mb-1">Bedrooms ({(data.rooms || []).length}) - tick a room if it is a hospice or bedridden room</p>
          {(data.rooms || []).length === 0 && <p className="text-sm text-muted-foreground">No bedrooms are set up for this home yet.</p>}
          {(data.rooms || []).map((r) => (
            <label key={r.id} className="flex items-center gap-2 text-sm py-1" data-testid="home-setup-room">
              <input type="checkbox" checked={form.hospice.has(r.id)} onChange={() => toggle(r.id)} />
              Room {r.room_number} <span className="text-muted-foreground">({ROOM_LABEL[r.room_type] || r.room_type}, {r.capacity} bed{r.capacity === 1 ? "" : "s"})</span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
