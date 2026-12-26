import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SHUTOFF_KINDS, shutoffsByKind, readShutoffs, saveShutoff, uploadShutoffPhoto, shutoffPhotoUrl,
} from "@/lib/homeShutoffApi";

function ShutoffRow({ facilityId, kind, label, value, onSaved }) {
  const [location, setLocation] = useState(value.location);
  const [photoPath, setPhotoPath] = useState(value.photo_path);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [url, setUrl] = useState(null);
  useEffect(() => { setLocation(value.location); setPhotoPath(value.photo_path); }, [value.location, value.photo_path]);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (photoPath) shutoffPhotoUrl(photoPath).then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [photoPath]);

  const save = async (nextPath = photoPath) => {
    setBusy(true); setMsg("");
    const r = await saveShutoff(facilityId, kind, location, nextPath);
    setBusy(false);
    setMsg(r.ok ? "Saved." : r.error);
    if (r.ok) onSaved();
  };
  const onPhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true); setMsg("Uploading photo...");
    const up = await uploadShutoffPhoto(facilityId, file);
    if (!up.ok) { setBusy(false); setMsg(up.error); return; }
    setPhotoPath(up.path);
    await save(up.path);
  };

  return (
    <div className="border rounded p-2 space-y-2" data-testid={`shutoff-${kind}`}>
      <p className="text-sm font-medium">{label}</p>
      <Input maxLength={500} placeholder="Where is it? For example: left side of the garage, behind the water heater"
        value={location} onChange={(e) => setLocation(e.target.value)} aria-label={`${label} location`} />
      {url && <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`${label} shutoff`} className="h-28 rounded border object-cover" /></a>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => save()} disabled={busy}>Save</Button>
        <label className="text-sm border rounded px-3 py-1 cursor-pointer bg-background">
          {photoPath ? "Replace photo" : "Add photo"}
          <input type="file" accept="image/*" className="hidden" onChange={onPhoto} disabled={busy} />
        </label>
        {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
      </div>
    </div>
  );
}

// Home Setup tab > Shutoffs: where the water main, irrigation, electrical main and gas shutoffs are, with a photo each.
export default function HomeShutoffs({ facilityId }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-shutoffs", facilityId],
    enabled: !!facilityId,
    queryFn: () => readShutoffs(facilityId),
    retry: false,
  });
  // Before the migration is applied the read function does not exist yet: show nothing rather than an error.
  if (isLoading || error) return null;
  const values = shutoffsByKind(data);
  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Shutoffs</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-2">
        <p className="text-xs text-muted-foreground">Write exactly where each shutoff is and add a photo, so anyone covering this home can find it fast in an emergency. Leave a box empty if the home has none.</p>
        <div className="grid gap-2 md:grid-cols-2">
          {SHUTOFF_KINDS.map(({ kind, label }) => (
            <ShutoffRow key={kind} facilityId={facilityId} kind={kind} label={label} value={values[kind]}
              onSaved={() => qc.invalidateQueries({ queryKey: ["home-shutoffs", facilityId] })} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
