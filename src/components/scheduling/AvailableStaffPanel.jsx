import React, { useMemo, useState } from "react";
import { X, GripVertical, Users } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { getStaffColor } from "@/lib/staffColor";
import { staffRoleLabel } from "@/lib/staffRoles";

/**
 * Available-staff rail (BUILD 3). Two interactions per row:
 *   • Click a name → onSelect(staff): opens the same caregiver detail panel the
 *     grid chips use (so unscheduled staff can be looked up too).
 *   • Drag a name onto an open cell → assigns them.
 * Rendered as a narrow left rail only while open, so the wide grid keeps its
 * full width by default. Colour dots match the grid chips.
 *
 * Layout rule (FIX): the NAME is the important part and never yields width to a
 * long role. The name gets the full row on its own line (truncates only against
 * the rail edge); the humanised role sits on a muted second line and truncates
 * there instead. Full name is always available on hover via the row title.
 */
export default function AvailableStaffPanel({ staffList = [], onClose, onSelect }) {
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = staffList.filter((s) => s.status !== "inactive");
    if (!needle) return rows;
    return rows.filter((s) =>
      `${s.name} ${(s.aka || []).join(" ")} ${s.role || ""} ${s.role ? staffRoleLabel(s.role) : ""}`
        .toLowerCase()
        .includes(needle),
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
          Click a name for details · drag it onto an open cell to assign.
        </p>
        {filtered.length === 0 ? (
          <div className="px-1 py-2 text-xs text-muted-foreground">No staff match.</div>
        ) : (
          <ul className="space-y-1">
            {filtered.map((s) => {
              const color = getStaffColor(s.id);
              const roleLabel = s.role ? staffRoleLabel(s.role) : "";
              const title = [s.name, s.aka?.length ? `aka ${s.aka.join(", ")}` : "", roleLabel]
                .filter(Boolean)
                .join(" · ");
              return (
                <li
                  key={s.id}
                  draggable
                  onDragStart={(e) => onDragStart(e, s)}
                  onClick={() => onSelect?.(s)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelect?.(s);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  style={{ borderLeft: `3px solid ${color.border}` }}
                  className="flex cursor-pointer items-start gap-1.5 rounded bg-muted/60 px-2 py-1 text-xs active:cursor-grabbing hover:bg-muted focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  title={title}
                >
                  <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color.swatch }} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.name}</span>
                    {roleLabel && (
                      <span className="block truncate text-[10px] text-muted-foreground">{roleLabel}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
