import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { DISCHARGE_TYPES, DISCHARGE_TYPE_VALUES, statusForDischargeType } from "@/lib/dischargeTypes";
import { overseerDischargeBlocker, overseerDischargeMinDate } from "@/lib/overseerResident";
import { overseerDischargeResident } from "@/lib/overseerDischargeApi";

const EMPTY = { date: "", type: "", reason: "" };

/**
 * Discharge dialog on the Administrator Overseer's resident page. The office runs the same discharge from the staff
 * resident page; this one goes through overseer_discharge_resident(), which limits her to her own homes.
 */
export default function OverseerDischargeDialog({ open, onOpenChange, resident, placementStart }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(EMPTY);
  const today = todayLA();
  const blocker = overseerDischargeBlocker(form, today, placementStart, DISCHARGE_TYPE_VALUES);

  const close = (v) => { onOpenChange(v); if (!v) setForm(EMPTY); };

  const discharge = useMutation({
    mutationFn: () => overseerDischargeResident({ residentId: resident.id, ...form }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident-assignments", resident.id] });
      qc.invalidateQueries({ queryKey: ["hold-events", resident.id] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      close(false);
      toast({
        title: `${resident.first_name} ${resident.last_name} discharged`,
        description: `Status: ${data.status_set}. The office has a task to check final billing.`,
      });
    },
    onError: (err) => toast({ title: "Not discharged", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Discharge {resident.first_name} {resident.last_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            This ends their stay, frees the bed and stops their monthly billing. The office gets a task to check the
            final bill. It is hard to undo, so check the date first.
          </p>
          <div>
            <Label>Discharge date *</Label>
            <Input type="date" className="mt-1" max={today} min={overseerDischargeMinDate(today, placementStart)}
              value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
            <p className="text-xs text-muted-foreground mt-1">The day they actually left. Up to 31 days back.</p>
          </div>
          <div>
            <Label>Discharge type *</Label>
            <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v }))}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select a discharge type" /></SelectTrigger>
              <SelectContent>
                {DISCHARGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {form.type && (
              <p className="text-xs text-muted-foreground mt-1">
                Status will be set to <span className="font-medium">{statusForDischargeType(form.type)}</span>.
              </p>
            )}
          </div>
          <div>
            <Label>Reason *</Label>
            <Textarea className="mt-1 min-h-[72px]" maxLength={1000}
              placeholder="Where they went and why"
              value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
          </div>
          {blocker && <p className="text-xs text-muted-foreground">{blocker}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
          <Button className="bg-orange-600 text-white hover:bg-orange-700"
            disabled={!!blocker || discharge.isPending} onClick={() => discharge.mutate()}>
            {discharge.isPending ? "Discharging..." : "Confirm discharge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
