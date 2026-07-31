import React, { useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle } from "lucide-react";

const OVERRIDE_REASONS = [
  { value: "hospital_no_docs", label: "Hospital has not provided documents yet" },
  { value: "after_hours", label: "After-hours return" },
  { value: "emergency", label: "Emergency return" },
  { value: "other", label: "Other (explain in notes)" },
];

export default function DischargeOverrideDialog({ open, onOpenChange, onConfirm, saving }) {
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [expectedDate, setExpectedDate] = useState("");

  const isValid = reason && notes.trim().length >= 10 && expectedDate;

  function handleConfirm() {
    if (!isValid) return;
    onConfirm({ reason, notes: notes.trim(), expectedDate });
  }

  function handleClose(open) {
    if (!open) {
      setReason("");
      setNotes("");
      setExpectedDate("");
    }
    onOpenChange(open);
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700">
            <AlertTriangle className="w-5 h-5" />
            Override Return — No Discharge Document
          </DialogTitle>
          <DialogDescription>
            This override allows marking a return without discharge documentation. It creates a compliance follow-up requirement and notifies all managers.
          </DialogDescription>
        </DialogHeader>

        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
          <strong>⚠ Compliance Notice:</strong> Discharge documentation will remain required. Reminders will be sent at 24h, 48h, and 72h to all managers. Unresolved overrides escalate to the compliance queue.
        </div>

        <div className="space-y-4">
          <div>
            <Label>Reason for Override <span className="text-destructive">*</span></Label>
            <Select value={reason} onValueChange={setReason}>
              <SelectTrigger className="mt-1">
                <SelectValue placeholder="Select reason..." />
              </SelectTrigger>
              <SelectContent>
                {OVERRIDE_REASONS.map(r => (
                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Notes <span className="text-destructive">*</span></Label>
            <Textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Explain the circumstances. Minimum 10 characters required."
              className="mt-1 min-h-[80px]"
            />
            {notes.trim().length > 0 && notes.trim().length < 10 && (
              <p className="text-xs text-destructive mt-1">Notes must be at least 10 characters.</p>
            )}
          </div>

          <div>
            <Label>Expected Document Upload Date <span className="text-destructive">*</span></Label>
            <Input
              type="date"
              value={expectedDate}
              onChange={e => setExpectedDate(e.target.value)}
              className="mt-1"
              /* eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres */
              min={new Date().toISOString().slice(0, 10)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleClose(false)}>Cancel</Button>
          <Button
            disabled={!isValid || saving}
            onClick={handleConfirm}
            className="bg-amber-600 hover:bg-amber-700 text-white"
          >
            {saving ? "Processing..." : "Confirm Override Return"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}