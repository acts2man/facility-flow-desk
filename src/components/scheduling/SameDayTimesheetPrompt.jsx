import React, { useState } from "react";
import { MailWarning, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { sendLinkNow, linkSkipMessage } from "@/lib/timesheetLinkSend";

/**
 * Same-day link prompt.
 *
 * Links are staged by a scheduled run for shifts starting ~15 hours out. A
 * caregiver added to the board AFTER that run has passed for their shift is never
 * looked at again by it: no email, no portal page, no signed timecard, and nothing
 * on screen saying so. This asks right after the assignment is placed:
 *   • Send now → issues the link for this one shift immediately.
 *   • Skip     → left unsent; the board then carries the amber "No link issued"
 *                payroll flag so the gap is still visible.
 *
 * COPY RULE: caregivers are 1099 contractors, so the word "timesheet" must never
 * appear here. Every noun comes from the LLC's own `llc_sender.doc_noun`
 * ("Activity Log", "Time Log", "Service Log", …), passed in as `info.docNoun`;
 * "Timesheet" is only ever rendered when that LLC's doc_noun is literally
 * "Timesheet". This mirrors docNounOf() in the shared caregiver email renderer.
 *
 * `info` = { assignmentId, staffName, firstName, docNoun, homeLabel, whenLabel }.
 */
export default function SameDayTimesheetPrompt({ open, onOpenChange, info, onDone }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const docNoun = (info?.docNoun && String(info.docNoun).trim()) || "Timesheet";
  // Prefer the explicit first name; otherwise take the leading word of the full
  // name. Falls back to a neutral subject so the sentence never reads "  is
  // scheduled…" for an unnamed row.
  const firstName =
    (info?.firstName && String(info.firstName).trim())
    || (info?.staffName ? String(info.staffName).trim().split(/\s+/)[0] : "")
    || "This caregiver";

  const close = () => { if (!busy) onOpenChange(false); };

  const send = async () => {
    if (!info?.assignmentId) { onOpenChange(false); return; }
    setBusy(true);
    try {
      const res = await sendLinkNow(info.assignmentId);
      if ((res?.sent ?? 0) >= 1) {
        toast({
          title: `${docNoun} link sent`,
          description: info.staffName ? `Sent to ${info.staffName}.` : undefined,
        });
      } else {
        // ok, but nothing went out — surface the reason for this one shift.
        const reason = res?.reason ?? res?.results?.[0]?.skipped;
        toast({ title: `${docNoun} link not sent`, description: linkSkipMessage(reason, docNoun) });
      }
      if (onDone) await onDone();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] send link now failed:", err);
      toast({
        variant: "destructive",
        title: `Couldn’t send the ${docNoun} link`,
        description: err?.message || String(err),
      });
      // Leave the dialog open so the scheduler can choose "Skip" and move on.
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    // Skip → unsent. The board raises the amber "No link issued" payroll flag
    // automatically because no link exists for this shift. Nothing to persist.
    if (onDone) await onDone();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MailWarning className="h-4 w-4 text-amber-600" /> Send {docNoun} link now?
          </DialogTitle>
          <DialogDescription>
            {info?.staffName ? `${info.staffName} · ` : ""}{info?.homeLabel}{info?.whenLabel ? ` · ${info.whenLabel}` : ""}
          </DialogDescription>
        </DialogHeader>

        <p className="text-sm text-foreground">
          {firstName} is scheduled within the next 15 hours, so the automatic link run has
          already passed for this shift. They will not receive a {docNoun} link unless one
          is sent now.
        </p>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={skip}>
            Skip
          </Button>
          <Button type="button" disabled={busy} onClick={send}>
            {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
            Send now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
