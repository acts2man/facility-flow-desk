import React, { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Trash2, ShieldAlert } from "lucide-react";

// Confirmation gate for removing a scheduled shift from the board. Deleting an
// assignment is destructive and has no undo on this screen, so a single stray
// click (or a mis-aimed tap on a tiny chip icon) must never delete a shift on
// its own. This names the caregiver, home, and date so the person confirming
// knows exactly what is about to be removed.
//
// ── AND IT ASKS ABOUT THE CAREGIVER'S DOCUMENT ──────────────────────────────
// timesheet_link.schedule_assignment_id is ON DELETE CASCADE from
// schedule_assignment, so removing a shift takes the caregiver's document link
// with it: the page they were emailed stops opening, immediately, with no notice
// to them. That IS usually what "remove this shift" means — the shift is off, so
// there is nothing to submit. It is not what it means when they worked the day
// and the board row is merely wrong, and there is no way to have both, because
// the document hangs off the shift.
//
// So the question is asked out loud, defaulting to yes:
//   YES  remove the shift; the link goes with it.
//   NO   remove nothing, and say why — if they still owe a report for this day,
//        the shift has to stay on the board.
//
// A shift that has ALREADY been submitted against is blocked outright and names
// the submitter. removeAssignmentGuarded refuses it at the database anyway; being
// told afterwards by a red toast is not a guardrail.
//
// COPY RULE: caregivers are 1099 contractors, so the document is called whatever
// their company calls it (llc_sender.doc_noun). "Timesheet" appears only when
// that is the configured noun.
export default function RemoveShiftConfirmDialog({
  open,
  onOpenChange,
  caregiverName,
  homeLabel,
  dateLabel,
  docNoun = "Timesheet",
  submission = null,
  onConfirm,
  busy = false,
}) {
  // Default YES — the common case is that the shift is genuinely off.
  const [cancelReport, setCancelReport] = useState(true);
  useEffect(() => { if (open) setCancelReport(true); }, [open]);

  const blocked = !!submission?.submitted;
  const submitter = submission?.submitterName || caregiverName || "Someone";
  const who = caregiverName || "Unassigned";

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v && !busy) onOpenChange?.(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-red-700">
            {blocked ? <ShieldAlert className="h-5 w-5" /> : <Trash2 className="h-5 w-5" />}
            {blocked ? `${submitter} has already submitted` : "Remove this shift?"}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              {!blocked && (
                <p className="text-sm text-muted-foreground">
                  This permanently removes the scheduled shift. It cannot be undone
                  from this screen.
                </p>
              )}
              <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2 text-sm dark:bg-red-500/10">
                <div className="font-semibold text-red-900 dark:text-red-200">{who}</div>
                <div className="mt-0.5 text-red-800 dark:text-red-300">{homeLabel || "—"}</div>
                <div className="text-red-800 dark:text-red-300">{dateLabel || "—"}</div>
              </div>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {/* The question lives OUTSIDE the description: radio inputs inside an
            aria-describedby target read badly, and this is a decision rather
            than a description. */}
        {blocked ? (
          <p className="text-sm text-muted-foreground">
            {submitter} filed {submission?.via === "timecard" ? "hours" : `a ${docNoun}`} for this
            shift{submission?.status ? ` (${submission.status})` : ""}. Removing the shift would take
            that submission’s link with it. Handle it on the Timesheets screen first — nothing has
            been changed here.
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">
              Cancel their {docNoun} for this day?
            </p>
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 text-sm hover:bg-accent/50">
              <input
                type="radio"
                className="mt-0.5"
                name="cancel-report"
                checked={cancelReport}
                disabled={busy}
                onChange={() => setCancelReport(true)}
              />
              <span>
                <span className="font-medium">Yes — they don’t owe one for this day.</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  The {docNoun} link for this shift stops working straight away. If {who} has
                  already opened it, it will no longer submit.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 text-sm hover:bg-accent/50">
              <input
                type="radio"
                className="mt-0.5"
                name="cancel-report"
                checked={!cancelReport}
                disabled={busy}
                onChange={() => setCancelReport(false)}
              />
              <span>
                <span className="font-medium">No — they still need to submit for this day.</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Then the shift has to stay: the {docNoun} lives on it and is deleted with it.
                  Reassign or re-time the shift instead of removing it.
                </span>
              </span>
            </label>
          </div>
        )}
        <AlertDialogFooter>
          {blocked ? (
            <Button onClick={() => onOpenChange?.(false)}>Close</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange?.(false)} disabled={busy}>
                {cancelReport ? "Cancel" : "Keep the shift"}
              </Button>
              <Button
                className="bg-red-600 text-white hover:bg-red-700"
                onClick={() => onConfirm?.(cancelReport)}
                disabled={busy || !cancelReport}
              >
                {busy ? "Removing…" : "Remove shift"}
              </Button>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
