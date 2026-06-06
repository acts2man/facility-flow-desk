import React, { useState } from "react";
import { DoorOpen, ChevronDown, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import BedRow from "./BedRow";

const ROOM_TYPE_LABELS = {
  private: "Private",
  shared_male: "Shared Male",
  shared_female: "Shared Female",
  caregiver: "Caregiver",
};

export default function RoomCard({ room, beds, residentMap, activeAssignmentByBed, onEdit, onDelete }) {
  const [open, setOpen] = useState(true);

  const occupiedCount = beds.filter(b => activeAssignmentByBed[b.id]).length;

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      {/* Room header */}
      <div
        className="flex items-center justify-between px-4 py-3 bg-muted/30 cursor-pointer select-none"
        onClick={() => setOpen(o => !o)}
      >
        <div className="flex items-center gap-3">
          {open ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
          <DoorOpen className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium text-sm text-foreground">Room {room.room_number}</span>
          {room.floor && <span className="text-xs text-muted-foreground">Floor {room.floor}</span>}
          {room.room_type && <Badge variant="outline" className="text-xs">{ROOM_TYPE_LABELS[room.room_type] || room.room_type}</Badge>}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {occupiedCount}/{beds.length} occupied
          </span>
          <div className="flex gap-1" onClick={e => e.stopPropagation()}>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onEdit(room)}>
              <Pencil className="w-3 h-3" />
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => onDelete(room.id)}>
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
      </div>

      {/* Beds list */}
      {open && (
        <div className="divide-y divide-border">
          {beds.length === 0 ? (
            <p className="text-xs text-muted-foreground px-10 py-3 italic">No beds in this room.</p>
          ) : (
            beds.map(bed => {
              const assignment = activeAssignmentByBed[bed.id];
              const resident = assignment ? residentMap[assignment.resident_id] : null;
              return (
                <BedRow
                  key={bed.id}
                  bed={bed}
                  resident={resident}
                  assignment={assignment}
                />
              );
            })
          )}
        </div>
      )}
    </div>
  );
}