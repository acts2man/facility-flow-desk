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
    // DO NOT REHIRE staff are removed entirely — they can never be dragged onto a
    // cell. (Inactive-but-not-flagged staff STAY, per BUILD 7, sorted after the
    // active ones and tagged in red below.)
    const rows = [...staffList].filter((s) => !s.do_not_rehire).sort((a, b) => {
      const ai = a.status && a.status !== "active" ? 1 : 0;
      const bi = b.status && b.status !== "active" ? 1 : 0;
      if (ai !== bi) return ai - bi;
      return String(a.name).localeCompare(String(b.name));
    });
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
              const inactive = !!(s.status && s.status !== "active");
              const roleLabel = s.role ? staffRoleLabel(s.role) : "";
              const title = [s.name, inactive ? "(inactive)" : "", s.aka?.length ? `aka ${s.aka.join(", ")}` : "", roleLabel]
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
                  style={inactive ? undefined : { borderLeft: `3px solid ${color.border}` }}
                  className={[
                    "flex cursor-pointer items-start gap-1.5 rounded px-2 py-1 text-xs active:cursor-grabbing focus:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    inactive
                      ? "border-l-[3px] border-l-red-500 bg-red-50 hover:bg-red-100 dark:bg-red-500/10 dark:hover:bg-red-500/20"
                      : "bg-muted/60 hover:bg-muted",
                  ].join(" ")}
                  title={title}
                >
                  <GripVertical className={["mt-0.5 h-3.5 w-3.5 shrink-0", inactive ? "text-red-400" : "text-muted-foreground"].join(" ")} />
                  {!inactive && (
                    <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color.swatch }} aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className={["flex items-center gap-1 truncate font-medium", inactive ? "text-red-700 dark:text-red-300" : ""].join(" ")}>
                      <span className="truncate">{s.name}</span>
                      {inactive && (
                        <span className="shrink-0 rounded bg-red-600 px-1 py-0.5 text-[9px] font-semibold uppercase leading-none text-white">
                          inactive
                        </span>
                      )}
                    </span>
                    {roleLabel && (
                      <span className={["block truncate text-[10px]", inactive ? "text-red-500/80" : "text-muted-foreground"].join(" ")}>{roleLabel}</span>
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
