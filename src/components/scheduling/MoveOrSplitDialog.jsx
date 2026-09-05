import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, Split, AlertTriangle, Building2 } from "lucide-react";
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
import { validateSplitPlan, MIN_TRAVEL_MINUTES } from "@/lib/scheduleIntent";

// ============================================================================
// "Is this a move, or a split shift?"
//
// The one question the board never asked, and the reason it kept having to
// guess. Two different operations produce the same-looking rows:
//
//   MOVE   one shift, at a different home. The caregiver's document link for the
//          old home stops working and a new one is issued for the new home —
//          trg_timesheet_link_on_schedule_change does both, off the facility
//          change alone. Nothing here revokes anything.
//   SPLIT  two shifts, two homes, one day. BOTH homes get a document, because
//          both homes had the caregiver. ONE home pays the day, because a
//          caregiver is paid one daily rate per day — and which one is a
//          decision only the office can make, so it is REQUIRED here.
//
// It opens in two situations, with the same words:
//   kind 'move'  an existing shift dragged to another home on the same date.
//   kind 'add'   a caregiver placed at a home they are not on yet, while they
//                already hold a shift at another home that date — asked BEFORE
//                the row is created, so backing out leaves the board untouched.
//
// COPY RULES, both non-negotiable in this codebase:
//   • Every home and every company is named. "H10 Golden Residence Senior Care
//     II — Abounding Peace LLC", never "#10" on its own.
//   • Caregivers are 1099 contractors, so the document is called whatever THEIR
//     company calls it (llc_sender.doc_noun — "Activity Log", "Time Log", …).
//     The literal word "Timesheet" appears only when that is the configured
//     noun. The two homes can belong to different companies and therefore use
//     different nouns; both are named rather than picking one.
//
// `request` is supplied by the page:
//   { kind, caregiverName, dayLabel, toHome, candidates: [{ row, home }],
//     defaultLeaveTime, defaultArriveTime, allowKeepBoth }
// where each home is { id, label, llcLabel, docNoun }.
//
// onResolve(answer | null) — null is the cancel, and the page writes nothing.
// ============================================================================
export default function MoveOrSplitDialog({ request, onResolve }) {
  const [choice, setChoice] = useState(null);          // 'move' | 'split' | 'both'
  const [pairRowId, setPairRowId] = useState("");
  const [payHomeId, setPayHomeId] = useState("");       // NO default — must be chosen
  const [leaveTime, setLeaveTime] = useState("");
  const [arriveTime, setArriveTime] = useState("");

  const candidates = useMemo(() => request?.candidates || [], [request]);

  // Re-seed for each new question. The paying home is deliberately left blank:
  // pre-selecting one would let a scheduler accept a payer they never read, and
  // "whichever home the drag started at" is precisely the guess this replaces.
  useEffect(() => {
    if (!request) return;
    setChoice(null);
    setPairRowId(candidates.length === 1 ? candidates[0].row.id : "");
    setPayHomeId("");
    setLeaveTime(request.defaultLeaveTime || "15:00");
    setArriveTime(request.defaultArriveTime || "15:30");
  }, [request, candidates]);

  if (!request) return null;

  const toHome = request.toHome || {};
  const pair = candidates.find((c) => c.row.id === pairRowId) || null;
  const fromHome = pair?.home || null;
  const needsPairChoice = candidates.length > 1;

  const split = validateSplitPlan({
    payHomeId,
    homeIds: [fromHome?.id, toHome.id],
    leaveTime,
    arriveTime,
  });
  const canSaveSplit = choice === "split" && split.ok;
  const canSaveMove = choice === "move" && !!pair;
  const canSaveBoth = choice === "both";
  const canSave = canSaveMove || canSaveSplit || canSaveBoth;

  const cancel = () => onResolve(null);
  const confirm = () => {
    if (!canSave) return;
    onResolve({
      choice,
      pairRowId: pair?.row?.id || null,
      payHomeId: choice === "split" ? payHomeId : null,
      leaveTime: choice === "split" ? leaveTime : null,
      arriveTime: choice === "split" ? arriveTime : null,
    });
  };

  const homeName = (h) => (h ? h.label : "the other home");
  const withCompany = (h) => (h && h.llcLabel ? `${h.label} — ${h.llcLabel}` : homeName(h));
  const nounFor = (h) => (h?.docNoun || "Timesheet");

  return (
    <Dialog open onOpenChange={(o) => { if (!o) cancel(); }}>
      <DialogContent className="max-h-[88dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Split className="h-5 w-5 text-purple-600" />
            Is this a move, or a split shift?
          </DialogTitle>
          <DialogDescription>
            {request.caregiverName || "This caregiver"} · {request.dayLabel || ""}
          </DialogDescription>
        </DialogHeader>

        {/* The sentence Troy asked for, with both homes named in full. */}
        <p className="text-sm text-foreground">
          {request.kind === "move" ? "Moving " : "Adding "}
          <strong>{request.caregiverName || "this caregiver"}</strong>
          {request.kind === "move" ? " from " : " at "}
          {request.kind === "move" ? (
            <>
              <strong>{homeName(fromHome)}</strong> to <strong>{homeName(toHome)}</strong>
            </>
          ) : (
            <>
              <strong>{homeName(toHome)}</strong>, and they are already at{" "}
              <strong>{candidates.map((c) => homeName(c.home)).join(", ")}</strong>
            </>
          )}
          {request.dayLabel ? <> on <strong>{request.dayLabel}</strong>.</> : "."}
        </p>

        {/* When they hold shifts at more than one other home that day, "move it"
            and "split with it" are ambiguous until the scheduler says which. */}
        {needsPairChoice && (
          <div>
            <Label className="text-xs text-muted-foreground">Which of their shifts does this refer to?</Label>
            <Select value={pairRowId} onValueChange={setPairRowId}>
              <SelectTrigger><SelectValue placeholder="Pick the shift" /></SelectTrigger>
              <SelectContent>
                {candidates.map((c) => (
                  <SelectItem key={c.row.id} value={c.row.id}>{withCompany(c.home)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="space-y-2">
          {/* ── MOVE ─────────────────────────────────────────────────────── */}
          <button
            type="button"
            onClick={() => setChoice("move")}
            disabled={!pair}
            className={[
              "w-full rounded-md border p-3 text-left transition disabled:opacity-50",
              choice === "move" ? "border-blue-500 bg-blue-50 dark:bg-blue-500/10" : "border-border hover:bg-accent/50",
            ].join(" ")}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              <ArrowRight className="h-4 w-4 text-blue-600" /> It’s a move
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              The shift changes home. {homeName(fromHome)} no longer has them; {homeName(toHome)} does.
              Their {nounFor(fromHome)} link for {homeName(fromHome)} stops working and a new{" "}
              {nounFor(toHome)} link goes out for {homeName(toHome)}.
            </span>
          </button>

          {/* ── SPLIT ────────────────────────────────────────────────────── */}
          <button
            type="button"
            onClick={() => setChoice("split")}
            disabled={!pair}
            className={[
              "w-full rounded-md border p-3 text-left transition disabled:opacity-50",
              choice === "split" ? "border-purple-500 bg-purple-50 dark:bg-purple-500/10" : "border-border hover:bg-accent/50",
            ].join(" ")}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Split className="h-4 w-4 text-purple-600" /> It’s a split shift
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              They work both homes on this day. {homeName(fromHome)} gets its own {nounFor(fromHome)} and{" "}
              {homeName(toHome)} gets its own {nounFor(toHome)}. One home pays the day — a caregiver is paid
              one daily rate however the hours divide.
            </span>
          </button>

          {choice === "split" && (
            <div className="space-y-3 rounded-md border border-purple-200 bg-purple-50/60 p-3 dark:border-purple-500/30 dark:bg-purple-500/5">
              {/* REQUIRED, and never pre-picked. */}
              <div>
                <Label className="flex items-center gap-1.5 text-xs font-semibold">
                  <Building2 className="h-3.5 w-3.5" /> Which home pays the day? (required)
                </Label>
                <Select value={payHomeId} onValueChange={setPayHomeId}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Choose the paying home" /></SelectTrigger>
                  <SelectContent>
                    {fromHome && <SelectItem value={fromHome.id}>{withCompany(fromHome)}</SelectItem>}
                    {toHome.id && <SelectItem value={toHome.id}>{withCompany(toHome)}</SelectItem>}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Both homes still get a time report. Only the home chosen here pays the daily rate.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs text-muted-foreground">Leaves {homeName(fromHome)} at</Label>
                  <Input type="time" value={leaveTime} onChange={(e) => setLeaveTime(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Arrives {homeName(toHome)} at</Label>
                  <Input type="time" value={arriveTime} onChange={(e) => setArriveTime(e.target.value)} />
                </div>
              </div>

              {!split.ok && split.error !== "pay_home_required" && (
                <p className="flex items-start gap-1.5 text-xs text-red-700 dark:text-red-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {split.error === "time_overlap"
                    ? `They arrive at ${homeName(toHome)} (${arriveTime}) before they leave ${homeName(fromHome)} (${leaveTime}). A caregiver can’t be in two homes at once.`
                    : split.error === "travel_gap"
                      ? `They need time to travel between homes — the arrival must be at least ${MIN_TRAVEL_MINUTES} minutes after they leave.`
                      : split.error === "times_required"
                        ? "Enter both the leave time and the arrival time."
                        : "Pick two different homes for the split."}
                </p>
              )}
              {split.error === "pay_home_required" && (
                <p className="text-xs font-medium text-purple-800 dark:text-purple-200">
                  Choose the paying home to save this split.
                </p>
              )}
            </div>
          )}

          {/* ── KEEP BOTH, UNLINKED ──────────────────────────────────────────
              Only on an ADD, and deliberately last and plain. It is what the
              board does today, and a real coverage emergency still needs it —
              but it is now a stated choice rather than the silent default, and
              it still falls through to the overlapping-hours warning. */}
          {request.allowKeepBoth && (
            <button
              type="button"
              onClick={() => setChoice("both")}
              className={[
                "w-full rounded-md border p-3 text-left transition",
                choice === "both" ? "border-amber-500 bg-amber-50 dark:bg-amber-500/10" : "border-dashed border-border hover:bg-accent/50",
              ].join(" ")}
            >
              <span className="text-sm font-semibold">Neither — keep both as separate shifts</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                Two unlinked shifts. Nothing records which home pays, so the day can be paid twice.
                Use this only when the hours genuinely belong to two separate arrangements.
              </span>
            </button>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
          <Button type="button" disabled={!canSave} onClick={confirm}>
            {choice === "split" ? "Save as a split shift" : choice === "both" ? "Keep both shifts" : "Move the shift"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
