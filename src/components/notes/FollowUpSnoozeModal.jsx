import React, { useState } from "react";
import { format, addDays } from "date-fns";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, Info, ShieldAlert } from "lucide-react";
import { snoozeBannerCopy } from "@/lib/snoozeLadder";

const REASONS = [
  { value: "waiting_external", label: "Waiting on external party" },
  { value: "waiting_internal", label: "Waiting on internal team member" },
  { value: "resident_situation_changed", label: "Resident situation changed" },
  { value: "other", label: "Other" },
];

const TONE = {
  info: { wrap: "bg-blue-50 border-blue-200 text-blue-800", Icon: Info },
  amber: { wrap: "bg-amber-50 border-amber-200 text-amber-800", Icon: AlertTriangle },
  red: { wrap: "bg-red-50 border-red-200 text-red-800", Icon: ShieldAlert },
};

/**
 * Snooze modal. The banner copy/tone adapts by attempt number (snoozeBannerCopy).
 * Past four snoozes each snooze needs a manager approval: with none waiting the snooze button is replaced with
 * "Request manager approval" (onRequestApproval); with one waiting the modal only says so.
 */
export default function FollowUpSnoozeModal({ open, onOpenChange, followUp, authorName, onSnooze, onRequestApproval, busy }) {
  const count = followUp?.snooze_count || 0;
  const banner = snoozeBannerCopy(count, authorName || "the note author", {
    granted: !!followUp?.manager_approval_granted,
    requested: !!followUp?.approval_requested,
  });
  const showForm = !banner.requestApprovalMode && !banner.waitingForApproval;
  const tone = TONE[banner.tone] || TONE.info;
  const ToneIcon = tone.Icon;

  const [newDate, setNewDate] = useState(format(addDays(new Date(), 7), "yyyy-MM-dd"));
  const [reasonCode, setReasonCode] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [context, setContext] = useState("");

  const otherNeedsText = reasonCode === "other" && !reasonText.trim();
  const canSubmit = !!reasonCode && !otherNeedsText && !!newDate;

  const submit = () => {
    if (banner.requestApprovalMode) { onRequestApproval(); return; }
    if (!canSubmit) return;
    const combinedText = [reasonText.trim(), context.trim()].filter(Boolean).join(" — ");
    onSnooze({ new_due_date: newDate, reason_code: reasonCode, reason_text: combinedText });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Snooze follow-up</DialogTitle></DialogHeader>

        <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${tone.wrap}`}>
          <ToneIcon className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">{banner.title}</p>
            {banner.body && <p className="text-xs mt-0.5">{banner.body}</p>}
          </div>
        </div>

        {showForm && (
          <div className="space-y-3 mt-1">
            <div>
              <Label className="text-xs">New due date</Label>
              <Input type="date" value={newDate} onChange={e => setNewDate(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label className="text-xs">Reason *</Label>
              <Select value={reasonCode} onValueChange={setReasonCode}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select a reason" /></SelectTrigger>
                <SelectContent>
                  {REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {reasonCode === "other" && (
              <div>
                <Label className="text-xs">Please specify *</Label>
                <Input value={reasonText} onChange={e => setReasonText(e.target.value)} className="mt-1" placeholder="Reason detail" />
              </div>
            )}
            <div>
              <Label className="text-xs">Additional context (optional)</Label>
              <Textarea value={context} onChange={e => setContext(e.target.value)} className="mt-1 min-h-[60px]" />
            </div>
            <p className="text-xs text-muted-foreground">Snooze history is visible in the note thread.</p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {banner.waitingForApproval ? null : banner.requestApprovalMode ? (
            <Button onClick={submit} disabled={busy} className="bg-red-600 text-white hover:bg-red-700">
              {busy ? "…" : "Request manager approval"}
            </Button>
          ) : (
            <Button onClick={submit} disabled={!canSubmit || busy}>{busy ? "Snoozing…" : "Snooze"}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
