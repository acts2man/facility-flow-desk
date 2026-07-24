// Reject-a-timesheet dialog for the Timesheets review screen.
//
// Rejecting a timecard is no longer a one-click action: it requires a written
// comment. This dialog collects that comment (multi-line, required — the submit
// button stays disabled until it is non-empty) and, BEFORE submit, warns the
// reviewer when the caregiver has no email on file so they know the caregiver
// will not be auto-notified.

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { AlertTriangle } from 'lucide-react';
import { fmtDate } from '@/lib/timesheetsData';

export default function RejectTimecardDialog({ row, open, onClose, onConfirm, submitting }) {
  const [comment, setComment] = useState('');

  // Reset the comment whenever a different card opens.
  useEffect(() => {
    if (open) setComment('');
  }, [open, row?.tc?.id]);

  const hasEmail = !!row?.caregiverEmail;
  const canSubmit = comment.trim().length > 0 && !submitting;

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
            onClick={() => onConfirm(comment.trim())}
          >
            {submitting ? 'Rejecting…' : hasEmail ? 'Reject & notify' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
