import React, { useState } from "react";
import { Check, Lock, StickyNote, MessageSquare, AlertTriangle, X } from "lucide-react";
import { getStaffColor } from "@/lib/staffColor";

// Resolve the label shown on a slot chip: linked staff name wins, then the raw
// spreadsheet source_name, then "Unassigned" (never a bare blank).
function staffLabel(row, staffById) {
  const s = row.staff_id ? staffById[row.staff_id] : null;
  if (s) return s.name;
  if (row.source_name) return row.source_name;
  return "Unassigned";
}

// aka + note tooltip text for a slot chip (native title — cheap across the
// hundreds of chips a full period renders).
function chipTitle(row, staffById) {
  const parts = [];
  const s = row.staff_id ? staffById[row.staff_id] : null;
  if (s?.aka?.length) parts.push(`Also known as: ${s.aka.join(", ")}`);
  if (row.note) parts.push(`Note: ${row.note}`);
  if (row.lead_note) parts.push(`Lead note: ${row.lead_note}`);
  if (row.locked) parts.push("Locked");
  if (row.confirmed_at) parts.push("Confirmed");
  return parts.join("\n");
}

function SlotChip({ row, staffById, warned, draggable, onChipClick, onChipRemove, onDragStartRow }) {
  const confirmed = !!row.confirmed_at;
  // BUILD 5 — stable per-caregiver colour: a solid identity dot + coloured left
  // edge. Text stays on the theme foreground, so contrast is never harmed and
  // confirmed/warned background states stay legible.
  const color = getStaffColor(row.staff_id);
  // A remove affordance is offered only when the caller can manage AND the cell
  // isn't locked (a locked cell is read-only until unlocked from the dialog).
  const canRemove = !!onChipRemove && draggable;
  return (
    <div
      title={chipTitle(row, staffById)}
      draggable={draggable}
      onDragStart={draggable ? (e) => onDragStartRow(e, row) : undefined}
      onClick={onChipClick ? (e) => { e.stopPropagation(); onChipClick(row); } : undefined}
      style={row.staff_id ? { borderLeft: `3px solid ${color.border}` } : undefined}
      className={[
        "group/chip flex items-center gap-1 rounded px-1.5 py-1 text-[11px] leading-tight",
        draggable ? "cursor-grab active:cursor-grabbing" : onChipClick ? "cursor-pointer" : "",
        warned
          ? "bg-red-50 text-red-800 ring-1 ring-red-300"
          : confirmed
            ? "bg-emerald-50 text-emerald-800"
            : "bg-muted text-foreground",
      ].join(" ")}
    >
      {row.staff_id && (
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: color.swatch }}
          aria-hidden="true"
        />
      )}
      {confirmed && <Check className="h-3 w-3 shrink-0 text-emerald-600" />}
      {warned && <AlertTriangle className="h-3 w-3 shrink-0 text-red-600" />}
      <span className="truncate">{staffLabel(row, staffById)}</span>
      <span className="ml-auto flex items-center gap-0.5 text-muted-foreground">
        {row.note && <StickyNote className="h-3 w-3" />}
        {row.lead_note && <MessageSquare className="h-3 w-3 text-sky-600" />}
        {row.locked && <Lock className="h-3 w-3" />}
        {canRemove && (
          <button
            type="button"
            aria-label={`Remove ${staffLabel(row, staffById)} from this shift`}
            title="Remove from this shift"
            onClick={(e) => { e.stopPropagation(); onChipRemove(row); }}
            onDragStart={(e) => e.preventDefault()}
            className="ml-0.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-red-100 hover:text-red-600 focus:opacity-100 focus:outline-none group-hover/chip:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * Schedule grid. Rows = homes, columns = the period's days, cells = slots 1-4
 * stacked. Interactions:
 *   • Click a caregiver chip → onChipClick(row) (opens the detail panel).
 *   • Click the cell background → onCellClick(home, day) (cell actions dialog:
 *     the accessible/touch assign · remove path).
 *   • Drag a chip onto another cell → move; drag from the staff rail onto a cell
 *     → assign. Both surface through onCellDrop(home, day, payload).
 * `warnings` is a Set of "staffId|serviceDate" keys from the double-pay guard.
 */
export default function ScheduleGrid({
  days = [],
  homes = [],
  cellIndex = {},
  staffById = {},
  onCellClick,
  onChipClick,
  onChipRemove,
  onCellDrop,
  canManage = false,
  warnings,
  loading,
}) {
  const [dropKey, setDropKey] = useState(null); // "facilityId|iso" being hovered
  const cellKey = (facilityId, iso) => `${facilityId}|${iso}`;
  const isWarned = (row, iso) =>
    warnings && row.staff_id ? warnings.has(`${row.staff_id}|${iso}`) : false;

  const onDragStartRow = (e, row) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/json", JSON.stringify({ type: "move", id: row.id }));
  };

  const handleDrop = (e, home, day) => {
    e.preventDefault();
    setDropKey(null);
    if (!onCellDrop) return;
    let payload = null;
    try {
      payload = JSON.parse(e.dataTransfer.getData("application/json"));
    } catch {
      return;
    }
    if (payload) onCellDrop(home, day, payload);
  };

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-muted/60">
            <th className="sticky left-0 z-10 min-w-[220px] border-b border-r border-border bg-muted/60 p-2 text-left font-semibold">
              Home
            </th>
            {days.map((d, i) => (
              <th
                key={d.iso}
                className={[
                  "min-w-[110px] border-b border-border p-2 text-center font-medium",
                  i === 7 ? "border-l-2 border-l-border" : "",
                  d.weekend ? "bg-muted" : "",
                ].join(" ")}
              >
                <div className="text-xs text-muted-foreground">{d.dow}</div>
                <div>{d.label}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {homes.map((home) => (
            <tr key={home.id} className="align-top">
              <th className="sticky left-0 z-10 border-b border-r border-border bg-card p-2 text-left font-normal">
                <div className="font-semibold">
                  H{home.home_number} — {home.name}
                </div>
                <div className="text-xs text-muted-foreground">{home.llc_label}</div>
              </th>
              {days.map((d, i) => {
                const rows = cellIndex[cellKey(home.id, d.iso)] || [];
                const k = cellKey(home.id, d.iso);
                const dropActive = canManage && dropKey === k;
                return (
                  <td
                    key={d.iso}
                    className={[
                      "border-b border-border p-1 align-top",
                      i === 7 ? "border-l-2 border-l-border" : "",
                      d.weekend ? "bg-muted/40" : "",
                      onCellClick ? "cursor-pointer hover:bg-accent/50" : "",
                      dropActive ? "outline outline-2 outline-primary/60" : "",
                    ].join(" ")}
                    onClick={onCellClick ? () => onCellClick(home, d, rows) : undefined}
                    onDragOver={canManage && onCellDrop ? (e) => { e.preventDefault(); setDropKey(k); } : undefined}
                    onDragLeave={canManage && onCellDrop ? () => setDropKey((cur) => (cur === k ? null : cur)) : undefined}
                    onDrop={canManage && onCellDrop ? (e) => handleDrop(e, home, d) : undefined}
                  >
                    <div className="flex flex-col gap-1">
                      {rows.length === 0 ? (
                        <div className="rounded border border-dashed border-border px-1.5 py-1 text-center text-[11px] text-muted-foreground">
                          {onCellClick ? "+ assign" : "—"}
                        </div>
                      ) : (
                        rows.map((row) => (
                          <SlotChip
                            key={row.id}
                            row={row}
                            staffById={staffById}
                            warned={isWarned(row, d.iso)}
                            draggable={canManage && !row.locked}
                            onChipClick={onChipClick}
                            onChipRemove={canManage ? onChipRemove : undefined}
                            onDragStartRow={onDragStartRow}
                          />
                        ))
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          {homes.length === 0 && !loading && (
            <tr>
              <td colSpan={days.length + 1} className="p-6 text-center text-muted-foreground">
                No homes match the current filter.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
