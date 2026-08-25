import React from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Users } from "lucide-react";
import { formatDayISO } from "@/lib/copyForwardRange";

// Shown BEFORE a shift is written, when it would put a caregiver at two homes at
// OVERLAPPING times on one day.
//
// WHY THIS EXISTS AT THE POINT OF CREATION
// ----------------------------------------------------------------------------
// Catching double-bookings only when the schedule is copied forward would let
// every hand-made one through — which is exactly how the original 60 got onto
// the board in the first place. The copy reproduced them; it did not invent
// them. So the same rule is applied the moment a caregiver is dropped onto a
// cell, pasted into one, picked in the shift drawer, or moved.
//
// WARN, NOT BLOCK — deliberately, and for the same reason the unavailability
// guard warns: real coverage emergencies happen and the office sometimes knows
// something the board does not. What must never happen is it going in SILENTLY.
//
// A caregiver at two homes with NON-overlapping times is a split day — a mid-day
// handover — and this dialog never opens for one.
//
// Controlled by the parent via a `request` object:
//   { name, serviceDate, homeName, clashes: [{ homeName, timeLabel }] }
// onConfirm() / onCancel() both close it.
export default function DoubleBookedWarningDialog({ request, onConfirm, onCancel }) {
  if (!request) return null;

  const name = request.name || "This caregiver";
  const clashes = request.clashes || [];
  const dayLabel = formatDayISO(request.serviceDate) || request.serviceDate || "";

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-5 w-5 text-red-600" />
            They are already working that day
          </DialogTitle>
        </DialogHeader>

        {/* The facts as labelled rows: a scheduler has to see BOTH homes and both
            sets of hours side by side to judge whether this is really possible. */}
        <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 rounded-md border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900 dark:bg-red-950/40">
          <dt className="text-muted-foreground">Caregiver</dt>
          <dd className="font-medium">{name}</dd>

          <dt className="text-muted-foreground">Day</dt>
          <dd className="font-medium">{dayLabel || "—"}</dd>

          <dt className="text-muted-foreground">Adding at</dt>
          <dd className="font-medium">
            {request.homeName || "this home"}
            {request.timeLabel ? <span className="text-muted-foreground"> · {request.timeLabel}</span> : null}
          </dd>

          <dt className="text-muted-foreground">
            {clashes.length === 1 ? "Already at" : "Already at"}
          </dt>
          <dd className="font-medium">
            {clashes.map((c, i) => (
              <span key={i} className="block">
                {c.homeName}
                {c.timeLabel ? <span className="text-muted-foreground"> · {c.timeLabel}</span> : null}
              </span>
            ))}
          </dd>
        </dl>

        <p className="flex items-start gap-2 text-sm font-medium text-red-800 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Those hours overlap — they cannot be at both homes. A caregiver is paid
            one day rate per day, so the shift nobody works still produces a
            timesheet nobody submits, and both homes think they are covered.
          </span>
        </p>

        <p className="text-xs text-muted-foreground">
          If they are handing over mid-day, set the hours so the two shifts don’t
          overlap and this warning goes away — that is an ordinary split day, not a
          double-booking.
        </p>

        <DialogFooter>
          {/* Cancel is the safe default and comes first: the common case is that
              somebody meant a different caregiver or a different day. */}
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button variant="destructive" onClick={onConfirm}>
            Schedule anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
