import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";

const TYPE_LABELS = {
  pre_assessment_call: "Pre-Assessment Call",
  in_person: "In-Person Assessment",
  facility_tour: "Facility Tour",
};

export default function ScheduleDialog({ open, onOpenChange, leadId, assessmentType, existing, onSaved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({ scheduled_date: "", scheduled_time: "", assessor_name: "", notes: "", status: "scheduled" });

  useEffect(() => {
    if (existing) setForm({ scheduled_date: existing.scheduled_date || "", scheduled_time: existing.scheduled_time || "", assessor_name: existing.assessor_name || "", notes: existing.notes || "", status: existing.status || "scheduled" });
    else setForm({ scheduled_date: "", scheduled_time: "", assessor_name: "", notes: "", status: "scheduled" });
  }, [existing, open]);

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));

  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.AssessmentSchedule.update(existing.id, data)
      : base44.entities.AssessmentSchedule.create({ ...data, resident_id: leadId, assessment_type: assessmentType }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assessment-schedules", leadId] });
      toast({ title: `${TYPE_LABELS[assessmentType] || "Assessment"} scheduled` });
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Schedule {TYPE_LABELS[assessmentType] || "Assessment"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label className="text-xs">Date *</Label>
            <Input type="date" value={form.scheduled_date} onChange={f("scheduled_date")} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Time</Label>
            <Input type="time" value={form.scheduled_time} onChange={f("scheduled_time")} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Assessor Name</Label>
            <Input value={form.assessor_name} onChange={f("assessor_name")} placeholder="Staff member" />
          </div>
          {existing && (
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select value={form.status} onValueChange={fs("status")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["scheduled","completed","rescheduled","cancelled"].map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={f("notes")} rows={2} placeholder="Optional notes..." />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => mutation.mutate(form)} disabled={!form.scheduled_date || mutation.isPending}>
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}