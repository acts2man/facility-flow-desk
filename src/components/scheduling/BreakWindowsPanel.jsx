import React, { useState } from "react";
import { Coffee, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { applyBreaksToPeriod } from "@/lib/schedulingData";

const toTimeInput = (v) => (v ? String(v).slice(0, 5) : "");
const fromTimeInput = (v) => (v && v.trim() ? v.trim() : null);

/**
 * Break windows panel (step 5). Shows the pay_cycle_setting defaults and lets
 * a team lead bulk-apply one set of break windows to every shift in the
 * current period. Per-cell editing lives in CellActionsDialog.
 */
export default function BreakWindowsPanel({
  open,
  onOpenChange,
  defaults,
  period,
  caps = { canManage: false },
  onApplied,
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [b, setB] = useState(null);

  // Seed the form from the defaults the first time it opens.
  const seed = () => ({
    b1s: toTimeInput(defaults?.default_break_1_start) || "11:00",
    b1e: toTimeInput(defaults?.default_break_1_end) || "12:00",
    b2s: toTimeInput(defaults?.default_break_2_start) || "14:00",
    b2e: toTimeInput(defaults?.default_break_2_end) || "15:00",
  });
  const form = b || seed();
  const set = (patch) => setB({ ...form, ...patch });

  const applyBulk = async () => {
    if (!period?.period_start || !period?.period_end) return;
    setBusy(true);
    try {
      const n = await applyBreaksToPeriod(period.period_start, period.period_end, {
        break_1_start: fromTimeInput(form.b1s),
        break_1_end: fromTimeInput(form.b1e),
        break_2_start: fromTimeInput(form.b2s),
        break_2_end: fromTimeInput(form.b2e),
      });
      toast({ title: `Breaks applied to ${n} shift${n === 1 ? "" : "s"} this period` });
      if (onApplied) await onApplied();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] bulk break apply failed:", err);
      toast({
        variant: "destructive",
        title: "Apply failed",
        description: err?.message || err?.details || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Coffee className="h-5 w-5" /> Break windows
          </DialogTitle>
          <DialogDescription>
            Defaults come from the pay-cycle settings. Edit and apply to every shift in the
            current period.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-md bg-muted/60 p-2 text-xs text-muted-foreground">
          Defaults — Break 1 {toTimeInput(defaults?.default_break_1_start) || "11:00"}–
          {toTimeInput(defaults?.default_break_1_end) || "12:00"} · Break 2{" "}
          {toTimeInput(defaults?.default_break_2_start) || "14:00"}–
          {toTimeInput(defaults?.default_break_2_end) || "15:00"}
        </div>

        <div className="space-y-3">
          <div>
            <Label className="text-xs text-muted-foreground">Break 1</Label>
            <div className="flex items-center gap-2">
              <Input type="time" value={form.b1s} disabled={!caps.canManage}
                onChange={(e) => set({ b1s: e.target.value })} className="w-[130px]" />
              <span>–</span>
              <Input type="time" value={form.b1e} disabled={!caps.canManage}
                onChange={(e) => set({ b1e: e.target.value })} className="w-[130px]" />
            </div>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Break 2</Label>
            <div className="flex items-center gap-2">
              <Input type="time" value={form.b2s} disabled={!caps.canManage}
                onChange={(e) => set({ b2s: e.target.value })} className="w-[130px]" />
              <span>–</span>
              <Input type="time" value={form.b2e} disabled={!caps.canManage}
                onChange={(e) => set({ b2e: e.target.value })} className="w-[130px]" />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={applyBulk} disabled={!caps.canManage || busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Apply to all shifts in this period
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
