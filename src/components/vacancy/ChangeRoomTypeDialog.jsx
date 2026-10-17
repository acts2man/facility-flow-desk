import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  CHANGEABLE_ROOM_TYPES, roomTypeLabel, roomChangeWarnings, canSaveRoomTypeChange,
} from "@/lib/roomType";
import { setRoomType } from "@/lib/roomTypeData";

/**
 * "Change type" for one room on the Vacancy Tracker. Writes ONLY through
 * set_room_type() (role-gated in the database). `residents` are the room's
 * CURRENT residents (active assignment -> bed -> room), passed in by the tracker.
 */
export default function ChangeRoomTypeDialog({ open, onOpenChange, room, facilityName, residents }) {
  const queryClient = useQueryClient();
  const currentType = room?.room_type || null;
  const [newType, setNewType] = useState("");
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (open) { setNewType(""); setReason(""); setAcknowledged(false); }
  }, [open, room?.id]);

  const warnings = useMemo(() => (newType ? roomChangeWarnings(newType, residents) : []), [newType, residents]);
  const hasContradiction = warnings.some((w) => w.contradicts);
  const canSave = canSaveRoomTypeChange({ currentType, newType, reason, hasContradiction, acknowledged });

  const mutation = useMutation({
    mutationFn: () => setRoomType({
      roomId: room.id, newType, reason: reason.trim(), acknowledgeMismatch: hasContradiction && acknowledged,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["all-rooms"] });
      onOpenChange(false);
    },
  });

  if (!room) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!mutation.isPending) onOpenChange(v); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Change room type</DialogTitle>
          <DialogDescription>
            {facilityName} · Room {room.room_number} — currently <strong>{roomTypeLabel(currentType).label}</strong>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>New type</Label>
            <Select value={newType} onValueChange={(v) => { setNewType(v); setAcknowledged(false); }}>
              <SelectTrigger><SelectValue placeholder="Choose a type" /></SelectTrigger>
              <SelectContent>
                {CHANGEABLE_ROOM_TYPES.map((t) => (
                  <SelectItem key={t} value={t} disabled={t === currentType}>
                    {roomTypeLabel(t).label}{t === currentType ? " (current)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {hasContradiction && (
            <div className="rounded-lg border-4 border-red-600 bg-red-50 p-4" role="alert">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-7 h-7 shrink-0" />
                <p className="text-lg font-extrabold uppercase tracking-wide">
                  People living here don't match a {roomTypeLabel(newType).label.toLowerCase()}
                </p>
              </div>
              <ul className="mt-3 space-y-1">
                {warnings.map((w) => (
                  <li key={w.id} className={`text-sm ${w.contradicts ? "font-bold text-red-800" : "text-slate-700"}`}>
                    {w.name} — {w.sexLabel}{w.contradicts ? " (does not match)" : ""}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm text-red-800">
                Saving is allowed (for example, mid-swap), but this room will show a red <strong>Mismatch</strong> flag
                on the Vacancy Tracker until the people in it match its type.
              </p>
              <label className="mt-3 flex items-start gap-2 text-sm font-semibold text-red-900 cursor-pointer">
                <Checkbox
                  checked={acknowledged}
                  onCheckedChange={(v) => setAcknowledged(v === true)}
                  className="mt-0.5"
                  aria-label="I understand the residents don't match this room type"
                />
                I understand the residents listed above don't match this room type, and I still want to change it.
              </label>
            </div>
          )}

          {!hasContradiction && warnings.length > 0 && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              <p className="font-medium mb-1">Living here now:</p>
              <ul className="space-y-0.5">
                {warnings.map((w) => <li key={w.id}>{w.name} — {w.sexLabel}</li>)}
              </ul>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="room-type-reason">Reason (required)</Label>
            <Textarea
              id="room-type-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why is this room's type changing?"
              rows={3}
            />
          </div>

          {mutation.isError && (
            <p className="text-sm text-red-600">{mutation.error?.message}</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>Cancel</Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={!canSave || mutation.isPending}
            variant={hasContradiction ? "destructive" : "default"}
          >
            {mutation.isPending ? "Saving…" : "Save type"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
