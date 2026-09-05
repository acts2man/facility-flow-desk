import React, { useEffect, useMemo, useState } from "react";
import { Split, ArrowRight, AlertTriangle, Loader2 } from "lucide-react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { markDayAsSplit, clearSplit } from "@/lib/schedulingData";
// The travel gap is defined ONCE, in the pure intent module, and imported by
// every dialog and every write that enforces it — so the button this dialog
// disables and the refusal markDayAsSplit throws can no longer disagree.
import { MIN_TRAVEL_MINUTES } from "@/lib/scheduleIntent";

// timestamptz → Pacific "HH:MM" (24h) for prefilling the time inputs.
function laHM(ts) {
  if (!ts) return "";
  const s = typeof ts === "string" && !ts.endsWith("Z") && !ts.includes("+") ? ts + "Z" : ts;
  const d = new Date(s);
  if (isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
}

// Minutes-since-midnight for an 'HH:MM' string (mirrors the server-side check).
function hmMinutes(hhmm) {
  const [h, m] = String(hhmm || "").split(":").map((n) => parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}


/**
 * Mark a caregiver's day as a SPLIT across two homes (BUILD 1 + BUILD 4).
 *
 * The caregiver must already be scheduled at BOTH homes on the day (that is the
 * exact situation the board flags as "double-booked" today). This dialog turns
 * that into an intentional split:
 *   • which home they START at — this is the PAY home (stored explicitly)
 *   • the time they LEAVE it
 *   • which home they MOVE to, and the time they ARRIVE
 *
 * Pay rule shown to the scheduler (never a dollar amount, never an LLC name):
 * the caregiver is paid ONE daily rate by the home where their day started.
 *
 * BUILD 4 integrity: the second home's arrival must be at or after the first
 * home's departure — a person can't be in two homes at once — so overlapping
 * times are blocked with a clear message before anything is written.
 */
export default function SplitShiftDialog({
  open,
  onOpenChange,
  staff,
  serviceDate,
  dayLabel,
  dayRows = [],
  homeLabelFor,
  onSaved,
}) {
  const { toast } = useToast();
  const [payHomeId, setPayHomeId] = useState("");
  const [moveHomeId, setMoveHomeId] = useState("");
  const [leaveTime, setLeaveTime] = useState("");
  const [arriveTime, setArriveTime] = useState("");
  const [busy, setBusy] = useState(false);

  // Distinct homes this caregiver is scheduled at on the day (each with its row).
  const dayHomes = useMemo(() => {
    const seen = new Map();
    (dayRows || []).forEach((r) => { if (!seen.has(r.facility_id)) seen.set(r.facility_id, r); });
    return Array.from(seen.entries()).map(([id, row]) => ({ id, row }));
  }, [dayRows]);

  const existingGroupId = useMemo(
    () => (dayRows || []).map((r) => r.split_group_id).find(Boolean) || null,
    [dayRows],
  );

  // (Re)seed the form whenever the dialog opens for a new cell.
  useEffect(() => {
    if (!open) return;
    if (dayHomes.length < 2) return;
    // If already a split, preselect the stored pay home; else default the first.
    const payRow = dayRows.find((r) => r.is_pay_home) || dayHomes[0].row;
    const pay = payRow.facility_id;
    const move = (dayHomes.find((h) => h.id !== pay) || {}).id || "";
    setPayHomeId(pay);
    setMoveHomeId(move);
    const payRowForTime = dayRows.find((r) => r.facility_id === pay);
    const moveRowForTime = dayRows.find((r) => r.facility_id === move);
    setLeaveTime(laHM(payRowForTime?.shift_end) || "20:00");
    setArriveTime(laHM(moveRowForTime?.shift_start) || "20:00");
  }, [open, dayHomes, dayRows]);

  // Travel-time gap between leaving the first home and arriving at the second.
  const gapMinutes = leaveTime && arriveTime ? hmMinutes(arriveTime) - hmMinutes(leaveTime) : null;
  const overlap = gapMinutes != null && gapMinutes < 0; // arrival earlier than departure
  const tooClose = gapMinutes != null && gapMinutes >= 0 && gapMinutes < MIN_TRAVEL_MINUTES; // no travel time
  const timeInvalid = overlap || tooClose;
  const sameHome = payHomeId && moveHomeId && payHomeId === moveHomeId;
  const canSave = dayHomes.length >= 2 && payHomeId && moveHomeId && !sameHome && leaveTime && arriveTime && !timeInvalid && !busy;

  const payRow = dayRows.find((r) => r.facility_id === payHomeId) || null;
  const moveRow = dayRows.find((r) => r.facility_id === moveHomeId) || null;

  const save = async () => {
    if (!payRow || !moveRow) {
      toast({ variant: "destructive", title: "Pick both homes", description: "Choose the start (pay) home and the home they move to." });
      return;
    }
    setBusy(true);
    try {
      await markDayAsSplit({
        payAssignmentId: payRow.id,
        moveAssignmentId: moveRow.id,
        serviceDate,
        leaveTime,
        arriveTime,
        moveShiftEnd: moveRow.shift_end || null,
      });
      toast({ title: "Marked as a split shift" });
      if (onSaved) await onSaved();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] mark split failed:", err);
      toast({
        variant: "destructive",
        title: err?.code === "SPLIT_TIME_OVERLAP" ? "Times overlap"
          : err?.code === "SPLIT_TRAVEL_GAP" ? "Not enough travel time"
          : err?.code === "SPLIT_COLUMNS_MISSING" ? "Database update needed"
          : "Couldn’t mark split",
        description: err?.message || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const unsplit = async () => {
    if (!existingGroupId) return;
    setBusy(true);
    try {
      await clearSplit(existingGroupId);
      toast({ title: "Split cleared" });
      if (onSaved) await onSaved();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] clear split failed:", err);
      toast({ variant: "destructive", title: "Couldn’t clear split", description: err?.message || String(err) });
    } finally {
      setBusy(false);
    }
  };

  const label = (id) => (homeLabelFor ? homeLabelFor(id) : id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Split className="h-4 w-4 text-purple-600" /> Mark as split shift
          </DialogTitle>
          <DialogDescription>
            {staff?.name} · {dayLabel || serviceDate}
          </DialogDescription>
        </DialogHeader>

        {dayHomes.length < 2 ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            A split needs the caregiver scheduled at <strong>two</strong> homes on this day. Assign them
            to the second home first (drag them onto it), then mark the day as a split.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md bg-purple-50 p-2.5 text-xs text-purple-800 dark:bg-purple-500/10 dark:text-purple-200">
              The caregiver is paid <strong>one daily rate</strong> by the home where their day
              <strong> starts</strong>. Working the second home later does not create a second day’s pay.
            </div>

            {/* Start / pay home */}
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <div>
                <Label className="text-xs text-muted-foreground">Starts at (pay home)</Label>
                <Select value={payHomeId} onValueChange={(v) => { setPayHomeId(v); if (v === moveHomeId) setMoveHomeId(""); }}>
                  <SelectTrigger><SelectValue placeholder="Start home" /></SelectTrigger>
                  <SelectContent>
                    {dayHomes.map((h) => (<SelectItem key={h.id} value={h.id}>{label(h.id)}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Leaves at</Label>
                <Input type="time" value={leaveTime} onChange={(e) => setLeaveTime(e.target.value)} className="w-[130px]" />
              </div>
            </div>

            <div className="flex justify-center text-muted-foreground">
              <ArrowRight className="h-4 w-4" />
            </div>

            {/* Move-to home */}
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <div>
                <Label className="text-xs text-muted-foreground">Moves to</Label>
                <Select value={moveHomeId} onValueChange={setMoveHomeId}>
                  <SelectTrigger><SelectValue placeholder="Second home" /></SelectTrigger>
                  <SelectContent>
                    {dayHomes.filter((h) => h.id !== payHomeId).map((h) => (
                      <SelectItem key={h.id} value={h.id}>{label(h.id)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Arrives at</Label>
                <Input type="time" value={arriveTime} onChange={(e) => setArriveTime(e.target.value)} className="w-[130px]" />
              </div>
            </div>

            {overlap && (
              <div className="flex items-start gap-1.5 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                They arrive at the second home ({arriveTime}) before they leave the first ({leaveTime}).
                A caregiver can’t be in two homes at once — adjust the times to save.
              </div>
            )}
            {tooClose && (
              <div className="flex items-start gap-1.5 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                They need time to travel between homes — the arrival must be at least 15 minutes after they leave.
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          {existingGroupId ? (
            <Button type="button" variant="ghost" className="text-muted-foreground" disabled={busy} onClick={unsplit}>
              Clear split
            </Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            {dayHomes.length >= 2 && (
              <Button type="button" disabled={!canSave} onClick={save}>
                {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                {existingGroupId ? "Update split" : "Mark split"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
