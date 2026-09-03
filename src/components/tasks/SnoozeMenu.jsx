import React, { useState } from "react";
import { AlarmClock, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { todayLA } from "@/lib/dateLA";
import {
  SNOOZE_PRESETS,
  formatSnoozeDate,
  isSnoozed,
  snoozeUntil,
} from "@/lib/taskSnooze";

/**
 * "Snoozed until <date>" mark for a task hidden by a snooze.
 *
 * Only rendered when the viewer has switched "Show snoozed" on — the whole
 * point of a snooze is that the task is out of the way until then — so its job
 * is to say WHY this row is in a list it would not normally be in.
 */
export function SnoozedBadge({ task }) {
  if (!isSnoozed(task)) return null;
  return (
    <Badge
      className="bg-slate-100 text-slate-600 border-0 gap-1"
      title="Hidden from the queues until this date. It is still open — snoozing changes nothing else."
    >
      <AlarmClock className="w-3 h-3" /> Snoozed until {formatSnoozeDate(task.snoozed_until)}
    </Badge>
  );
}

/**
 * Snooze control: three presets, a custom date, and an un-snooze.
 *
 * A snooze is "not now", NOT "done" — it sets `snoozed_until` and touches
 * nothing else. The task keeps its status, its due date, its assignee and its
 * overdue mark; it is simply hidden from the lists until the date passes.
 *
 * @param {object} props
 * @param {object} props.task
 * @param {(untilDate: string|null) => void} props.onSnooze  null = un-snooze
 * @param {boolean} [props.busy]
 * @param {"button"|"link"} [props.variant] how the trigger renders
 */
export default function SnoozeMenu({ task, onSnooze, busy, variant = "button" }) {
  const [customOpen, setCustomOpen] = useState(false);
  const [customDate, setCustomDate] = useState("");
  const snoozed = isSnoozed(task);
  const today = todayLA();
  const customInvalid = !customDate || customDate <= today;

  const trigger =
    variant === "link" ? (
      <button
        type="button"
        disabled={busy}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
      >
        <AlarmClock className="w-3.5 h-3.5" /> {snoozed ? "Snoozed" : "Snooze"}
      </button>
    ) : (
      <Button size="sm" variant="ghost" disabled={busy} className="h-7 gap-1.5 px-2 text-xs">
        <AlarmClock className="w-3.5 h-3.5" /> {snoozed ? "Snoozed" : "Snooze"}
      </Button>
    );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            Hide this from the queues until…
            <span className="block mt-0.5">It stays open — nothing else changes.</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {SNOOZE_PRESETS.map((days) => (
            <DropdownMenuItem
              key={days}
              onSelect={() => onSnooze(snoozeUntil(days, today))}
              className="text-sm"
            >
              <span>{days} days</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {formatSnoozeDate(snoozeUntil(days, today))}
              </span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            onSelect={(e) => {
              // Keep the menu's close from swallowing the dialog open.
              e.preventDefault();
              setCustomDate("");
              setCustomOpen(true);
            }}
            className="text-sm"
          >
            Pick a date…
          </DropdownMenuItem>
          {snoozed && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onSnooze(null)} className="text-sm">
                <BellRing className="w-3.5 h-3.5 mr-2" /> Un-snooze now
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Snooze until…</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label className="text-xs">Show this task again on</Label>
            <ValidatedDateInput value={customDate} onChange={(e) => setCustomDate(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              The task stays open and keeps its due date — it is only hidden from the lists
              until this date.
            </p>
            {customDate && customDate <= today && (
              <p className="text-xs text-destructive">Pick a date after today.</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCustomOpen(false)}>Cancel</Button>
            <Button
              disabled={customInvalid || busy}
              onClick={() => {
                onSnooze(customDate);
                setCustomOpen(false);
              }}
            >
              Snooze
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
