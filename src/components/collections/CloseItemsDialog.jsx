import React, { useEffect, useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { COLLECTIONS_SKIP_REASONS, validateSkip, money } from "@/lib/collectorReport";

/**
 * Shown when Done is pressed on items with no attempt logged today.
 * Two ways forward: log what was done (the normal path, it opens the contact
 * dialog for one item or the bulk update for several, where each resident is
 * still ticked), or say why nothing was needed today.
 */
export default function CloseItemsDialog({ open, onOpenChange, items, onLogWork, onCloseWithReason }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) { setReason(""); setNote(""); setError(null); setSaving(false); }
  }, [open]);

  const list = items || [];
  const n = list.length;

  async function submitReason() {
    const problem = validateSkip(reason, note);
    if (problem) { setError(problem); return; }
    setSaving(true);
    const res = await onCloseWithReason(reason, note.trim());
    setSaving(false);
    if (res?.error) { setError(res.error.message || String(res.error)); return; }
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{n === 1 ? "Nothing logged on this account yet" : `${n} accounts have nothing logged yet`}</DialogTitle>
          <DialogDescription>
            To close {n === 1 ? "it" : "them"}, log what you did (a call, voicemail, email or text),
            or tell us why nothing was needed today.
          </DialogDescription>
        </DialogHeader>

        <ul className="max-h-40 overflow-y-auto text-sm border rounded-md divide-y">
          {list.map((i) => (
            <li key={i.rowId || i.id} className="flex justify-between px-3 py-1.5">
              <span className="truncate">{i.residentName || "Unknown"}{i.payerName ? ` · ${i.payerName}` : ""}</span>
              <span className="text-muted-foreground tabular-nums">{money(i.amount)}</span>
            </li>
          ))}
        </ul>

        <Button className="w-full" onClick={() => { onOpenChange(false); onLogWork(list); }}>
          Log what I did
        </Button>

        <div className="space-y-2 pt-2 border-t">
          <Label className="text-sm font-medium">Nothing was needed today</Label>
          <RadioGroup value={reason} onValueChange={(v) => { setReason(v); setError(null); }}>
            {COLLECTIONS_SKIP_REASONS.map((r) => (
              <div key={r.value} className="flex items-center gap-2">
                <RadioGroupItem value={r.value} id={`skip-${r.value}`} />
                <Label htmlFor={`skip-${r.value}`} className="font-normal">{r.label}</Label>
              </div>
            ))}
          </RadioGroup>
          <Textarea
            placeholder={reason === "skip_other" ? "Why nothing was needed (required)" : "Note (optional)"}
            value={note}
            maxLength={1000}
            onChange={(e) => { setNote(e.target.value); setError(null); }}
            rows={2}
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="outline" disabled={!reason || saving} onClick={submitReason}>
            {saving ? "Saving…" : "Close with this reason"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
