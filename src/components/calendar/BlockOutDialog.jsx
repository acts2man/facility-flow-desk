// "Block out": a person marks days she is not available (vacation, out sick, a personal day). It lands on her own calendar as a
// day out; others see only "Out" (executives and she see the reason). Written by calendar_block_save, own calendar only.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BLOCK_REASONS, blockOutProblem, addDays } from "@/lib/overseerCalendar";
import { calendarBlockSave } from "@/lib/calendarApi";

export default function BlockOutDialog({ open, onOpenChange, today, initial, onSaved }) {
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [reason, setReason] = useState("vacation");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const id = initial?.block_id || null;

  useEffect(() => {
    if (!open) return;
    setBusy(false); setError(null);
    setFrom(initial?.date || today);
    setTo(initial?.end_date || initial?.date || today);
    setReason(initial?.reason || "vacation");
    setNote(initial?.notes || "");
  }, [open, initial, today]);

  const problem = blockOutProblem({ from, to, reason });
  const save = async () => {
    setBusy(true); setError(null);
    try {
      await calendarBlockSave({ id, from, to, reason, note: note.trim() });
      onSaved?.();
      onOpenChange(false);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{id ? "Change block-out" : "Block out days"}</DialogTitle>
          <DialogDescription>
            Mark days you are away (vacation, out sick, a personal day). They show on your calendar as a day out, and
            everyone else sees only &quot;Out&quot;.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div>
            <Label>Reason</Label>
            <div className="flex flex-wrap gap-1.5 mt-1" role="radiogroup" aria-label="Reason">
              {BLOCK_REASONS.map((r) => (
                <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} onClick={() => setReason(r.id)}
                  className={`px-3 py-1 rounded-full border ${reason === r.id ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="block-from">First day</Label>
              <Input id="block-from" type="date" value={from} min={addDays(today, -31)}
                onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} />
            </div>
            <div>
              <Label htmlFor="block-to">Last day</Label>
              <Input id="block-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
          <div>
            <Label htmlFor="block-note">Note (optional, only you and executives see it)</Label>
            <Input id="block-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>
          {problem && <p className="text-xs text-amber-700">{problem}</p>}
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={save} disabled={busy || !!problem}>{busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}{id ? "Save" : "Block out"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
