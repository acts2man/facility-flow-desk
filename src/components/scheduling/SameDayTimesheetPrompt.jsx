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
import { sendTimesheetNow, timesheetSkipMessage } from "@/lib/schedulingData";

/**
 * Same-day timesheet prompt (BUILD 5).
 *
 * The hourly dispatcher issues a timesheet link ~15 hours before a shift. When a
 * caregiver is added to the board INSIDE that window they would otherwise get
 * nothing, so we ask right after the assignment is made:
 *   • Yes → send the timesheet now (calls the issue-timesheet-links dispatcher
 *           directly as the signed-in user, for this one shift).
 *   • No  → leave it unsent; the shift then shows a "no timesheet issued" badge.
 *
 * `info` = { assignmentId, staffName, homeLabel, whenLabel }.
 */
export default function SameDayTimesheetPrompt({ open, onOpenChange, info, onDone }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const close = () => { if (!busy) onOpenChange(false); };

  const send = async () => {
    if (!info?.assignmentId) { onOpenChange(false); return; }
    setBusy(true);
    try {
      const res = await sendTimesheetNow(info.assignmentId);
      if ((res?.sent ?? 0) >= 1) {
        toast({ title: "Timesheet sent", description: info.staffName ? `Sent to ${info.staffName}.` : undefined });
      } else {
        // ok, but nothing went out — surface the skip reason for this one shift.
        const reason = res?.results?.[0]?.skipped;
        toast({ title: "Timesheet not sent", description: timesheetSkipMessage(reason) });
      }
      if (onDone) await onDone();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] send timesheet now failed:", err);
      toast({
        variant: "destructive",
        title: "Couldn’t send the timesheet",
        description: err?.message || String(err),
      });
      // Leave the dialog open so the scheduler can choose "No, not now" and move on.
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    // No → unsent. The board shows a "no timesheet issued" badge automatically
    // because no link exists for this shift. Nothing to persist.
    if (onDone) await onDone();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MailWarning className="h-4 w-4 text-amber-600" /> This shift starts soon
          </DialogTitle>
          <DialogDescription>
            {info?.staffName ? `${info.staffName} · ` : ""}{info?.homeLabel}{info?.whenLabel ? ` · ${info.whenLabel}` : ""}
          </DialogDescription>
        </DialogHeader>

        <p className="text-sm text-foreground">
          This shift starts in under 15 hours, so the automatic timesheet email may not go out in time.
          Send the timesheet now?
        </p>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={skip}>
            No, leave it unsent
          </Button>
          <Button type="button" disabled={busy} onClick={send}>
            {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
            Yes, send now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
