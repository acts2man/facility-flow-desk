import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fetchCanSetWindow, setReviewWindow } from "@/lib/placementFirstWeekApi";
import { supabase } from "@/lib/supabaseClient";

/**
 * "First-week check window: N days". The home's first-week check on a new placement is due by move-in + N days. It does not change when a payout is ready (that stays move-in + 8 days).
 * Only an Executive Director or App Manager can change N (the database checks it and logs the change).
 */
export default function ReviewWindowControl() {
  const qc = useQueryClient();
  const daysQ = useQuery({
    queryKey: ["placement-review-window"],
    queryFn: async () => { const { data, error } = await supabase.rpc("placement_first_week_window_days"); if (error) throw error; return data; },
    retry: false,
  });
  const canQ = useQuery({ queryKey: ["placement-review-window-can-set"], queryFn: fetchCanSetWindow, retry: false });
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState(null);
  const m = useMutation({
    mutationFn: () => setReviewWindow({ days: Number(days), note, dryRun: false }),
    onSuccess: (r) => {
      if (!r?.ok) { setError(r?.error || "Could not save."); return; }
      setOpen(false); setError(null);
      qc.invalidateQueries({ queryKey: ["placement-review-window"] });
      qc.invalidateQueries({ queryKey: ["placement-payouts-overview"] });
      qc.invalidateQueries({ queryKey: ["placement-first-week-flags"] });
    },
    onError: (e) => setError(e.message),
  });
  if (daysQ.data == null) return null;
  return (
    <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2" data-testid="review-window">
      First-week check window: <b>{daysQ.data} days</b> after move-in.
      {canQ.data === true && (
        <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => { setDays(String(daysQ.data)); setNote(""); setError(null); setOpen(true); }}>Change</Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Change the first-week check window</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">The home's first-week check is due this many days after move-in. Payout ready dates do not change.</p>
          <Input type="number" min={1} max={60} value={days} onChange={(e) => setDays(e.target.value)} />
          <Textarea rows={2} placeholder="Why is it changing? (required)" value={note} onChange={(e) => setNote(e.target.value)} />
          {error && <div className="text-xs text-amber-800">{error}</div>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={m.isPending || note.trim().length < 5 || !(Number(days) >= 1 && Number(days) <= 60)} onClick={() => m.mutate()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
