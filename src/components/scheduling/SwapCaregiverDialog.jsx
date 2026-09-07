import React from "react";
import { ArrowRightLeft, ShieldAlert, UserX } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

// ============================================================================
// Changing WHO is on a shift — stated plainly, and refused when it is too late.
//
// THE CASE THIS IS BUILT FROM. Assignment c4aed31c-0b2f-4856-85a1-707eae7c4a73,
// 2026-08-31, Legacy Lane Senior Living II. Created for Deaja Colline Malcolm,
// swapped to Shanice Downer, the link emailed to Shanice on 08/30, swapped back
// to Deaja on 08/31. Deaja received nothing at all. Shanice submitted on 09/01
// on her stale link and a lead approved it — approved hours on the wrong home
// and the wrong company. Since 2026-07-01, 35 shifts carried a live link
// belonging to somebody other than the person on the board, and in 31 of them
// the person on the board never got one.
//
// TWO OUTCOMES, AND ONLY TWO.
//
//   NOT SUBMITTED YET → say what will happen and let them do it. The outgoing
//   caregiver's link for this shift stops working; a new one goes to the
//   incoming caregiver. Both of those are the database's doing
//   (trg_timesheet_link_on_schedule_change revokes the stale link and queues the
//   replacement through timesheet_link_dispatch). Nothing in this dialog, or
//   anywhere in the client, writes to timesheet_link.
//
//   ALREADY SUBMITTED → refuse, and name who submitted. There is no "swap
//   anyway": a submission is somebody's hours, it may already be approved, and
//   it may already be on the wrong company. The trigger takes the same position
//   — it will not retire a 'used' link and raises a critical alert instead — so
//   letting the swap through here would only produce that alert after the fact.
//   The office has to decide who actually worked the day first, on /timesheets.
//
// UNASSIGNING is its own case and is described honestly rather than as a swap:
// the trigger returns early when the new staff_id is null, so nothing is revoked
// and nothing is re-issued. The shift simply stops naming anybody and the link
// already out there keeps working.
//
// The document is called whatever the caregiver's own company calls it
// (llc_sender.doc_noun); "Timesheet" only when that is the configured noun.
//
// `request` = { outgoingName, incomingName, homeLabel, llcLabel, dayLabel,
//               docNoun, submission: { submitted, submitterName, via, status } }
// ============================================================================
export default function SwapCaregiverDialog({ request, onConfirm, onCancel }) {
  if (!request) return null;

  const docNoun = request.docNoun || "Timesheet";
  const outgoing = request.outgoingName || "The caregiver on this shift";
  const incoming = request.incomingName || null;
  const where = [request.homeLabel, request.llcLabel].filter(Boolean).join(" — ");
  const submission = request.submission || null;
  const blocked = !!submission?.submitted;
  const submitter = submission?.submitterName || outgoing;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {blocked ? (
              <>
                <ShieldAlert className="h-5 w-5 text-red-600" />
                {submitter} has already submitted
              </>
            ) : incoming ? (
              <>
                <ArrowRightLeft className="h-5 w-5 text-blue-600" />
                Swap the person on this shift?
              </>
            ) : (
              <>
                <UserX className="h-5 w-5 text-amber-600" />
                Take {outgoing} off this shift?
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {[where, request.dayLabel].filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>

        {blocked ? (
          <div className="space-y-3">
            <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2 text-sm dark:bg-red-500/10">
              <p className="font-semibold text-red-900 dark:text-red-200">
                {submitter} filed {submission?.via === "timecard" ? "hours" : `a ${docNoun}`} for this shift
                {submission?.status ? ` (${submission.status})` : ""}.
              </p>
              <p className="mt-1 text-red-800 dark:text-red-300">
                That submission may already be approved, and if the shift changes hands now it is left
                sitting against {where || "this home"} — possibly the wrong home and the wrong company.
              </p>
            </div>
            <p className="text-sm text-muted-foreground">
              The swap has not been made and nothing has been sent. Decide who actually worked this day on
              the Timesheets screen first; the shift can be changed once that submission has been dealt
              with.
            </p>
          </div>
        ) : incoming ? (
          <div className="space-y-3">
            <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-sm">
              <dt className="text-muted-foreground">Coming off</dt>
              <dd className="font-medium">{outgoing}</dd>
              <dt className="text-muted-foreground">Going on</dt>
              <dd className="font-medium">{incoming}</dd>
            </dl>
            <p className="text-sm text-foreground">
              <strong>{outgoing}</strong>’s {docNoun} link for this shift will stop working, and a new{" "}
              {docNoun} link goes to <strong>{incoming}</strong>. If {outgoing} has already opened the old
              link, it will no longer submit.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-foreground">
              The shift stays on the board but will not name anybody.
            </p>
            <p className="text-sm text-muted-foreground">
              This does <strong>not</strong> withdraw {outgoing}’s {docNoun} link — an empty shift has
              nobody to re-issue to, so the link already sent to them keeps working. If {outgoing} must not
              submit for this day, remove the shift instead.
            </p>
          </div>
        )}

        <DialogFooter className="gap-2">
          {blocked ? (
            <Button type="button" onClick={onCancel}>Close</Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
              <Button type="button" onClick={onConfirm}>
                {incoming ? `Swap to ${incoming}` : "Leave the shift unassigned"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
