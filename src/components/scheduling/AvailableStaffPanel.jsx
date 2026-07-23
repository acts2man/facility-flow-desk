import React, { useMemo, useState } from "react";
import { X, GripVertical, Users } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { getStaffColor } from "@/lib/staffColor";

/**
 * Available-staff rail (BUILD 3). A drag source: drag a caregiver onto any open
 * cell to assign them. Rendered as a narrow left rail only while open, so the
 * wide grid keeps its full width by default. Colour dots match the grid chips.
 */
export default function AvailableStaffPanel({ staffList = [], onClose }) {
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = staffList.filter((s) => s.status !== "inactive");
    if (!needle) return rows;
    return rows.filter((s) =>
      `${s.name} ${(s.aka || []).join(" ")} ${s.role || ""}`.toLowerCase().includes(needle),
    );
  }, [staffList, q]);

  const onDragStart = (e, staff) => {
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("application/json", JSON.stringify({ type: "assign", staffId: staff.id }));
  };

  return (
    <div className="w-56 shrink-0 rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <Users className="h-4 w-4" /> Available staff
        </div>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose} aria-label="Close staff rail">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="p-2">
        <Input
          placeholder="Search…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-8"
        />
      </div>
      <div className="max-h-[60vh] overflow-y-auto px-2 pb-2">
        <p className="px-1 pb-1 text-[11px] text-muted-foreground">
          Drag a name onto an open cell to assign.
        </p>
        {filtered.length === 0 ? (
          <div className="px-1 py-2 text-xs text-muted-foreground">No staff match.</div>
        ) : (
          <ul className="space-y-1">
            {filtered.map((s) => {
              const color = getStaffColor(s.id);
              return (
                <li
                  key={s.id}
                  draggable
                  onDragStart={(e) => onDragStart(e, s)}
                  style={{ borderLeft: `3px solid ${color.border}` }}
                  className="flex cursor-grab items-center gap-1.5 rounded bg-muted/60 px-2 py-1 text-xs active:cursor-grabbing"
                  title={s.aka?.length ? `aka ${s.aka.join(", ")}` : undefined}
                >
                  <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color.swatch }} aria-hidden="true" />
                  <span className="truncate">{s.name}</span>
                  {s.role && <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{s.role}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
