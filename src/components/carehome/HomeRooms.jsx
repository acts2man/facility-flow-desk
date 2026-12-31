import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useReadOnlyMode } from "@/lib/AuthContext";
import { readRoomOccupants, moveResident, readRoomLog, residentName } from "@/lib/homeRoomsApi";

// Home Setup tab > Who is in each room. Pick a person from a bed's dropdown; the CRM shows what will happen (move or swap,
// and any room-type warning) and only changes the room after Confirm. Rooms only: billing and move-in dates are not touched.
export default function HomeRooms({ facilityId }) {
  const qc = useQueryClient();
  const viewAs = useReadOnlyMode();
  const [pending, setPending] = useState(null); // { residentId, bedId, preview }
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-room-occupants", facilityId], enabled: !!facilityId, retry: false,
    queryFn: () => readRoomOccupants(facilityId),
  });
  const log = useQuery({
    queryKey: ["home-room-log", facilityId], enabled: !!facilityId && !!data, retry: false,
    queryFn: () => readRoomLog(facilityId, 20),
  });
  // Before the migration is applied the read function does not exist yet: show nothing rather than an error.
  if (isLoading || error || !data) return null;

  const residents = data.residents || [];
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["home-room-occupants", facilityId] });
    qc.invalidateQueries({ queryKey: ["home-room-log", facilityId] });
  };
  const choose = async (bedId, residentId) => {
    setMsg(""); setPending(null);
    if (!residentId) return;
    setBusy(true);
    const preview = await moveResident(facilityId, residentId, bedId, true);
    setBusy(false);
    if (!preview.ok) { setMsg(preview.error); return; }
    setPending({ residentId, bedId, preview });
  };
  const confirm = async () => {
    setBusy(true);
    const r = await moveResident(facilityId, pending.residentId, pending.bedId, false, pending.preview);
    setBusy(false);
    setPending(null);
    setMsg(r.ok ? "Saved." : r.error);
    refresh(); // also after a refusal, so the list shows what is true now
  };

  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4"><CardTitle className="text-sm">Who is in each room</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 space-y-3">
        <p className="text-xs text-muted-foreground">
          {data.can_edit
            ? "Pick a person for a bed. If the bed already has someone, the two people trade places. This changes the room only; it does not change billing. A room that does not match the person's sex shows a warning but is allowed."
            : "This is who is in each room today. You can look but not change it."}
        </p>
        <div className="grid gap-2 md:grid-cols-2">
          {(data.rooms || []).map((room) => (
            <div key={room.id} className="border rounded p-2 space-y-1" data-testid={`room-${room.room_number}`}>
              <p className="text-sm font-medium">Room {room.room_number} <span className="text-muted-foreground font-normal">({String(room.room_type || "").replace("_", " ")})</span></p>
              {(room.beds || []).map((bed) => (
                <label key={bed.id} className="text-sm flex items-center justify-between gap-2">
                  <span>{bed.label || "Bed"}</span>
                  <select className="border rounded px-2 py-1 text-sm bg-background max-w-[60%]" disabled={!data.can_edit || viewAs || busy}
                    aria-label={`Room ${room.room_number} ${bed.label || "bed"}`}
                    value={bed.resident_id || ""} onChange={(e) => choose(bed.id, e.target.value)}>
                    <option value="">{bed.resident_id ? "" : "Empty"}</option>
                    {residents.map((r) => <option key={r.id} value={r.id}>{residentName(r)}</option>)}
                  </select>
                </label>
              ))}
            </div>
          ))}
        </div>
        {pending && (
          <div className="border rounded p-2 bg-muted/40 space-y-2" role="alert">
            <p className="text-sm">
              {pending.preview.kind === "swap"
                ? `${pending.preview.resident} (${pending.preview.from}) and ${pending.preview.other} (${pending.preview.to}) will trade places.`
                : `${pending.preview.resident} will move from ${pending.preview.from} to ${pending.preview.to}.`}
            </p>
            {(pending.preview.warnings || []).map((w) => <p key={w} className="text-sm text-amber-700">Warning: {w}</p>)}
            <div className="flex gap-2">
              <Button size="sm" onClick={confirm} disabled={busy}>Confirm</Button>
              <Button size="sm" variant="outline" onClick={() => setPending(null)} disabled={busy}>Cancel</Button>
            </div>
          </div>
        )}
        {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
        {(data.unplaced || []).length > 0 && (
          <div className="text-sm" data-testid="unplaced">
            <p className="font-medium">Residents of this home with no room</p>
            <p className="text-xs text-muted-foreground">They are placed on the Assignments page, not here.</p>
            <ul className="list-disc ml-5">{data.unplaced.map((r) => <li key={r.id}>{residentName(r)}</li>)}</ul>
          </div>
        )}
        {Array.isArray(log.data) && log.data.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer">Recent room changes</summary>
            <ul className="mt-1 space-y-1 text-xs">
              {log.data.map((l, i) => (
                <li key={i}>
                  {new Date(l.moved_at).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" })}: {l.resident} {l.from_label} to {l.to_label}
                  {l.swapped_with ? ` (traded with ${l.swapped_with})` : ""} by {l.by}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
