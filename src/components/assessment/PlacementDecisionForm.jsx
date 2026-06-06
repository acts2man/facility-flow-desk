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

export default function PlacementDecisionForm({ open, onOpenChange, leadId, existing, onDecisionMade }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({ decision: "", decision_date: "", decision_by: "", not_accepted_reason: "", notes: "" });

  useEffect(() => {
    if (existing) setForm({ decision: existing.decision || "", decision_date: existing.decision_date || "", decision_by: existing.decision_by || "", not_accepted_reason: existing.not_accepted_reason || "", notes: existing.notes || "" });
    else setForm({ decision: "", decision_date: new Date().toISOString().slice(0, 10), decision_by: "", not_accepted_reason: "", notes: "" });
  }, [existing, open]);

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));

  const mutation = useMutation({
    mutationFn: async (data) => {
      const record = existing
        ? await base44.entities.PlacementDecision.update(existing.id, data)
        : await base44.entities.PlacementDecision.create({ ...data, resident_id: leadId });
      // Advance lead status based on decision
      if (data.decision === "accepted") {
        await base44.entities.Lead.update(leadId, { status: "placed", stage_entered_at: new Date().toISOString() });
      } else {
        await base44.entities.Lead.update(leadId, { status: "closed_lost", stage_entered_at: new Date().toISOString() });
      }
      return record;
    },
    onSuccess: (_, data) => {
      qc.invalidateQueries({ queryKey: ["placement-decision", leadId] });
      qc.invalidateQueries({ queryKey: ["lead", leadId] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: data.decision === "accepted" ? "Lead placed!" : "Lead closed as not accepted" });
      onDecisionMade?.();
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Placement Decision</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label className="text-xs">Decision *</Label>
            <Select value={form.decision} onValueChange={fs("decision")}>
              <SelectTrigger><SelectValue placeholder="Select decision" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="accepted">Accepted</SelectItem>
                <SelectItem value="not_accepted">Not Accepted</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {form.decision === "not_accepted" && (
            <div className="space-y-1">
              <Label className="text-xs">Reason *</Label>
              <Select value={form.not_accepted_reason} onValueChange={fs("not_accepted_reason")}>
                <SelectTrigger><SelectValue placeholder="Select reason" /></SelectTrigger>
                <SelectContent>
                  {["Medical complexity","Behavioral concerns","Family declined","Payer not accepted","No available beds","Other"].map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Decision Date</Label>
            <Input type="date" value={form.decision_date} onChange={f("decision_date")} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Decision By</Label>
            <Input value={form.decision_by} onChange={f("decision_by")} placeholder="Staff name" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={f("notes")} rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => mutation.mutate(form)}
            disabled={!form.decision || (form.decision === "not_accepted" && !form.not_accepted_reason) || mutation.isPending}
            className={form.decision === "accepted" ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
          >
            {mutation.isPending ? "Saving..." : "Record Decision"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}