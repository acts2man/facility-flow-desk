// Reject-a-timesheet dialog for the Timesheets review screen.
//
// Rejecting a timecard is no longer a one-click action: it requires a written
// comment. This dialog collects that comment (multi-line, required — the submit
// button stays disabled until it is non-empty) and, BEFORE submit, warns the
// reviewer when the caregiver has no email on file so they know the caregiver
// will not be auto-notified.
//
// COPY RULE — the comment is emailed to the caregiver verbatim, and caregivers
// are 1099 contractors, so the word "timesheet" must never reach them. Two
// things guard that here:
//   1. A picklist of canned reasons ABOVE the box. Picking one seeds the box
//      with warm, plain wording already personalised with the caregiver's first
//      name and THIS LLC's own doc_noun. It is a starting point only — the box
//      stays fully editable and what the reviewer ends up with is what sends.
//   2. A banned-word warning below the box: if the final text says "timesheet"
//      and that is not this LLC's doc_noun, an inline warning appears with a
//      one-tap swap. It WARNS, never blocks — a reviewer may have a reason.
//
// The doc_noun comes off the screen row (row.docNoun, put there by
// lib/timesheetsData from the llc_sender list it already fetches) — no extra
// lookup. All wording/guard logic lives in lib/timecardRejectReasons.js so it
// is unit-testable without React.

import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { AlertTriangle } from 'lucide-react';
import { fmtDate } from '@/lib/timesheetsData';
import {
  REJECT_REASONS, OTHER_REASON_ID, fillReasonText, docNounOrDefault,
  hasBannedWord, swapBannedWord, bannedWordWarning,
} from '@/lib/timecardRejectReasons';

export default function RejectTimecardDialog({ row, open, onClose, onConfirm, submitting }) {
  const [comment, setComment] = useState('');
  // Which canned reason seeded this comment (null = free text from the start).
  // Kept even after the reviewer edits the text: they still STARTED from that
  // reason, which is what makes the counts meaningful.
  const [reasonId, setReasonId] = useState('');

  // Reset both the comment and the picked reason whenever a different card opens.
  useEffect(() => {
    if (open) {
      setComment('');
      setReasonId('');
    }
  }, [open, row?.tc?.id]);

  const docNoun = docNounOrDefault(row?.docNoun);
  const hasEmail = !!row?.caregiverEmail;
  const canSubmit = comment.trim().length > 0 && !submitting;
  const showBannedWarning = useMemo(
    () => hasBannedWord(comment, row?.docNoun),
    [comment, row?.docNoun],
  );

  // Picking a reason REPLACES the box: "Other" clears it for free text, every
  // other reason seeds the personalised wording.
  const pickReason = (id) => {
    setReasonId(id);
    setComment(id === OTHER_REASON_ID ? '' : fillReasonText(id, {
      caregiverName: row?.caregiverName,
      docNoun: row?.docNoun,
    }));
  };

  const handleOpenChange = (next) => {
    if (!next && !submitting) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject timesheet</DialogTitle>
          <DialogDescription>
            {row
              ? `${row.caregiverName} · ${row.homeName}${row.llcName ? ` · ${row.llcName}` : ''} · ${fmtDate(row.workDate)}`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {!hasEmail && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              No email on file for this caregiver — they will not be notified. You
              will need to tell them directly.
            </span>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="reject-reason">Common reason</Label>
          <Select value={reasonId} onValueChange={pickReason} disabled={submitting}>
            <SelectTrigger id="reject-reason">
              <SelectValue placeholder="Pick a reason to fill the message below…" />
            </SelectTrigger>
            <SelectContent>
              {REJECT_REASONS.map((r) => (
                <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {`Fills the message below, already personalised with the caregiver’s first name and this home’s wording (${docNoun}). Edit it however you like before sending.`}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="reject-comment">
            Reason for rejection <span className="text-red-600">*</span>
          </Label>
          <Textarea
            id="reject-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={5}
            autoFocus
            placeholder="Explain what's wrong and what the caregiver needs to correct before resubmitting…"
          />
          {showBannedWarning && (
            <div
              role="alert"
              className="flex flex-wrap items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">{bannedWordWarning(row?.docNoun)}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setComment((c) => swapBannedWord(c, row?.docNoun))}
              >
                Use “{docNoun}” instead
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {hasEmail
              ? 'This comment is emailed to the caregiver verbatim and saved on the timecard.'
              : 'This comment is saved on the timecard and used for your follow-up task.'}
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!canSubmit}
            onClick={() => onConfirm(comment.trim(), reasonId && reasonId !== OTHER_REASON_ID ? reasonId : null)}
          >
            {submitting ? 'Rejecting…' : hasEmail ? 'Reject & notify' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
