import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readSketches, addSketch, removeSketch, uploadSketchPhoto, sketchPhotoUrl } from "@/lib/homeRoomsApi";

function SketchImage({ path, label }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    sketchPhotoUrl(path).then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [path]);
  return url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={label || "Facility sketch"} className="h-40 rounded border object-contain bg-white" /></a> : null;
}

// Home Setup tab > Facility sketch: a picture of the home's floor sketch, kept so the walkthrough can be updated per home later.
export default function HomeSketches({ facilityId }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-sketches", facilityId], enabled: !!facilityId, retry: false,
    queryFn: () => readSketches(facilityId),
  });
  if (isLoading || error) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["home-sketches", facilityId] });
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true); setMsg("Uploading...");
    const up = await uploadSketchPhoto(facilityId, file);
    if (!up.ok) { setBusy(false); setMsg(up.error); return; }
    const r = await addSketch(facilityId, label, up.path, note);
    setBusy(false);
    setMsg(r.ok ? "Saved." : r.error);
    if (r.ok) { setLabel(""); setNote(""); refresh(); }
  };
  const remove = async (id) => {
    setBusy(true);
    const r = await removeSketch(facilityId, id);
    setBusy(false);
    setMsg(r.ok ? "Removed." : r.error);
    if (r.ok) refresh();
  };
  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Facility sketch</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-2">
        <p className="text-xs text-muted-foreground">Take or upload a picture of this home's sketch (floor plan). Add a short label such as "Main floor". Older pictures are kept.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="max-w-[220px]" maxLength={100} placeholder="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Sketch label" />
          <Input className="max-w-[320px]" maxLength={1000} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Sketch note" />
          <label className="text-sm border rounded px-3 py-1 cursor-pointer bg-background">
            Add sketch picture
            <input type="file" accept="image/*" className="hidden" onChange={onFile} disabled={busy} />
          </label>
          {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {(data || []).map((s) => (
            <div key={s.id} className="border rounded p-2 space-y-1" data-testid={`sketch-${s.id}`}>
              <p className="text-sm font-medium">{s.label || "Sketch"}</p>
              <SketchImage path={s.photo_path} label={s.label} />
              {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
              <Button size="sm" variant="outline" onClick={() => remove(s.id)} disabled={busy}>Remove</Button>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
