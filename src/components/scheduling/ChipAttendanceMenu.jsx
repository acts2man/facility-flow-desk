import React, { useState } from "react";
import { ClipboardCheck, Check, Clock, UserX, PhoneOff, X, Loader2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  attendanceMenuItems,
  needsInput,
  buildAttendanceWrite,
  noShowConfirmation,
  fmtServiceDate,
  toTimeInput,
} from "@/lib/attendanceMenu";

const ICONS = { confirmed: Check, late: Clock, absent: UserX, no_show: PhoneOff, clear: X };

// A menu and its follow-up dialog live inside one chip, and the chip has click,
// keydown and drag behaviour of its own (open the caregiver panel, grid keyboard
// shortcuts, drag to move). React bubbles events from a portal to its React
// ancestors, so the dialog's clicks and keys would reach the chip too. This
// wrapper stops them at the boundary: nothing that happens in the menu or the
// dialog can open the caregiver panel, the cell dialog or start a drag.
const stop = (e) => e.stopPropagation();

/**
 * Attendance control for a shift chip: Confirmed / Late / Absent /
 * No-call-no-show / Clear.
 *
 * It owns no write path. `onWrite(payload, message)` is supplied by the page and
 * calls setCellAck (the same function the cell dialog uses), shows the toast and
 * refreshes the grid. It resolves true when the write succeeded.
 *
 * Late asks for an expected arrival, Absent needs a reason, and No-call-no-show
 * (a disciplinary record) shows a confirmation naming the caregiver and date with
 * an optional note before anything is written.
 */
export default function ChipAttendanceMenu({ row, name, onWrite }) {
  const [mode, setMode] = useState(null); // null | 'late' | 'absent' | 'no_show'
  const [arrival, setArrival] = useState("07:00");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const items = attendanceMenuItems(row);
  const dateLabel = fmtServiceDate(row.service_date);

  const run = async (key, inputs) => {
    const built = buildAttendanceWrite(key, inputs);
    if (!built.ok) { setError(built.error); return false; }
    setSaving(true);
    try {
      return await onWrite(built.payload, built.message);
    } finally {
      setSaving(false);
    }
  };

  const choose = async (key) => {
    if (needsInput(key)) {
      setArrival(toTimeInput(row.expected_arrival) || "07:00");
      setReason("");
      setError("");
      setMode(key);
      return;
    }
    await run(key);
  };

  const submit = async () => {
    const ok = await run(mode, { arrival, reason });
    if (ok) { setMode(null); setReason(""); }
  };

  const close = () => { if (!saving) { setMode(null); setError(""); } };

  const label = `Attendance for ${name}`;

  return (
    <span onClick={stop} onMouseDown={stop} onKeyDown={stop} onDoubleClick={stop} className="inline-flex">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            title="Attendance — Confirmed, Late, Absent, No-call-no-show"
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            disabled={saving}
            // Hidden until the chip is hovered or this button is focused, but
            // always visible on a touch screen (no hover there) — and the hit area
            // grows on a coarse pointer so a finger can land on it.
            className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-primary group-hover/chip:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:p-1.5"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <ClipboardCheck className="h-3 w-3" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[11rem]">
          {items.map((it) => {
            const Icon = ICONS[it.key];
            return (
              <React.Fragment key={it.key}>
                {it.key === "clear" && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  onSelect={() => choose(it.key)}
                  className={it.key === "no_show" ? "text-red-700 focus:text-red-700" : undefined}
                >
                  <Icon className="mr-2 h-3.5 w-3.5" /> {it.label}
                </DropdownMenuItem>
              </React.Fragment>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={mode !== null} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {mode === "late" && "Mark late"}
              {mode === "absent" && "Mark absent"}
              {mode === "no_show" && "Record no-call-no-show"}
            </DialogTitle>
            <DialogDescription>
              {mode === "no_show"
                ? noShowConfirmation({ name, dateLabel })
                : `${name}${dateLabel ? ` · ${dateLabel}` : ""}`}
            </DialogDescription>
          </DialogHeader>

          {mode === "late" && (
            <div className="flex items-center gap-2">
              <Label htmlFor={`late-${row.id}`} className="text-xs text-muted-foreground">Expected arrival</Label>
              <Input id={`late-${row.id}`} type="time" className="w-[120px]" value={arrival}
                onChange={(e) => { setArrival(e.target.value); setError(""); }} />
            </div>
          )}
          {(mode === "absent" || mode === "no_show") && (
            <Input
              aria-label={mode === "absent" ? "Reason for absence" : "Note (optional)"}
              placeholder={mode === "absent" ? "Reason for absence…" : "Note (optional)…"}
              value={reason}
              onChange={(e) => { setReason(e.target.value); setError(""); }}
            />
          )}
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={close}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              variant={mode === "no_show" ? "destructive" : "default"}
              disabled={saving || (mode === "late" && !arrival) || (mode === "absent" && !reason.trim())}
              onClick={submit}
            >
              {mode === "no_show" ? "Record no-call-no-show" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
