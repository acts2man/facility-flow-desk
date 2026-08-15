import React from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Send, AlertTriangle } from 'lucide-react';
// Same Pacific formatters the Link column uses, so "sent Aug 14, 4:12 PM" reads
// identically here and in the cell the office just looked at.
import { fmtDayTime, fmtDate, homeLabel } from '@/lib/timesheetsData';

// Confirmation gate for "Resend link" on /timesheets.
//
// Resending is not free. It revokes the link the caregiver was already sent, so
// if they later find the older email it opens an expired page instead of their
// form. That is the right trade — they pressed for a resend because they cannot
// find the first one — but it is not something to do on a stray click, and the
// person confirming has to be told in plain words rather than in the word
// "reissue".
//
// It also NAMES THE ADDRESS. "I never got it" is most often a wrong address on
// the staff record, and resending to the same wrong address is the loop the
// office has been stuck in. Reading it out loud here is the one moment that loop
// gets broken before another send is burned.
export default function ResendLinkDialog({ row, open, busy = false, onClose, onConfirm }) {
  if (!row) return null;
  const docNoun = (row.docNoun && String(row.docNoun).trim()) || 'Timesheet';
  const email = row.caregiverEmail;
  // Only a link that actually REACHED them can stop working — a never-delivered
  // row has nothing in anyone's inbox to invalidate, so promising otherwise would
  // just be noise.
  const replaces = !!row.link?.sent_at;
  const sentLabel = row.link?.sent_at ? fmtDayTime(row.link.sent_at) : '';

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v && !busy) onClose?.(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Send className="h-5 w-5" />
            Send {row.caregiverName} a new {docNoun.toLowerCase()} link?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <div className="rounded-md border border-border px-3 py-2 text-sm">
                <div className="text-muted-foreground">Sending to</div>
                {email ? (
                  <div className="font-semibold text-foreground break-all">{email}</div>
                ) : (
                  <div className="font-semibold text-red-700 dark:text-red-300">
                    No email address on file — nothing can be sent.
                  </div>
                )}
                <div className="mt-1 text-muted-foreground">
                  {homeLabel(row)} · {fmtDate(row.workDate)}
                </div>
              </div>
              {replaces && (
                <div className="rounded-md border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm dark:bg-amber-500/10">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="h-4 w-4" />
                    This replaces the link already sent
                    {sentLabel ? <span className="font-normal">· {sentLabel}</span> : null}
                  </div>
                  <div className="mt-0.5 text-amber-900 dark:text-amber-200">
                    If they find the old email it will no longer work. Check the
                    address above is right before sending.
                  </div>
                </div>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onClose?.()} disabled={busy}>Cancel</Button>
          <Button onClick={() => onConfirm?.()} disabled={busy}>
            {busy ? 'Sending…' : replaces ? 'Replace and send' : 'Send link'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
