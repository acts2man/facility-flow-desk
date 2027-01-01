import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import LeadPhaseAssessments from "@/components/care/LeadPhaseAssessments";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const ASSESSMENT_TYPES = [
  { value: "pre_assessment",   label: "Pre-Assessment" },
  { value: "in_person",        label: "In-Person" },
  { value: "dementia",         label: "Dementia" },
  { value: "mental_health",    label: "Mental Health" },
  { value: "heavy_care",       label: "Heavy Care" },
  { value: "medical",          label: "Medical" },
  { value: "rcfe_evaluation",  label: "RCFE Evaluation" },
];

const TYPE_MAP = Object.fromEntries(ASSESSMENT_TYPES.map(t => [t.value, t.label]));

const TYPE_COLORS = {
  pre_assessment:  "bg-blue-50 text-blue-700",
  in_person:       "bg-indigo-50 text-indigo-700",
  dementia:        "bg-purple-50 text-purple-700",
  mental_health:   "bg-violet-50 text-violet-700",
  heavy_care:      "bg-orange-50 text-orange-700",
  medical:         "bg-red-50 text-red-700",
  rcfe_evaluation: "bg-emerald-50 text-emerald-700",
};

const emptyForm = { assessment_type: "pre_assessment", completed_date: "", summary_notes: "", created_by: "" };

export default function AssessmentsTab({ residentId }) {
  const who = usePersonLabel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);

  const { data: assessments = [], isLoading } = useQuery({
    queryKey: ["assessments", residentId],
    queryFn: () => base44.entities.Assessment.filter({ resident_id: residentId }, "-completed_date"),
    enabled: !!residentId,
  });

  const saveMutation = useMutation({
    mutationFn: (data) => editing
      ? base44.entities.Assessment.update(editing.id, data)
      : base44.entities.Assessment.create({ ...data, resident_id: residentId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assessments", residentId] });
      setOpen(false);
      setEditing(null);
      setForm(emptyForm);
      toast({ title: editing ? "Assessment updated" : "Assessment added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openNew = () => { setEditing(null); setForm(emptyForm); setOpen(true); };
  const openEdit = (a) => {
    setEditing(a);
    setForm({ assessment_type: a.assessment_type, completed_date: a.completed_date || "", summary_notes: a.summary_notes || "", created_by: a.created_by || "" });
    setOpen(true);
  };

  const f = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  return (
    <div className="space-y-4">
      <LeadPhaseAssessments residentId={residentId} />
      <div className="flex items-center">
        <span className="text-sm text-muted-foreground">{assessments.length} assessment{assessments.length !== 1 ? "s" : ""} on record</span>
        <Button size="sm" className="ml-auto" onClick={openNew}>
          <Plus className="w-3.5 h-3.5 mr-1.5" />Add Assessment
        </Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : assessments.length === 0 ? (
        <div className="text-center py-10 text-muted-foreground text-sm">No assessments on record.</div>
      ) : (
        <div className="space-y-2">
          {assessments.map(a => (
            <div key={a.id} className="border border-border rounded-lg p-4 bg-card flex items-start gap-3">
              <div className={`p-2 rounded-md ${TYPE_COLORS[a.assessment_type] || "bg-gray-50 text-gray-600"}`}>
                <ClipboardList className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap mb-0.5">
                  <Badge variant="outline" className={`text-xs ${TYPE_COLORS[a.assessment_type] || ""}`}>
                    {TYPE_MAP[a.assessment_type] || a.assessment_type}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {a.completed_date ? format(new Date(a.completed_date), "MMM d, yyyy") : "—"}
                  </span>
                  {a.created_by && <span className="text-xs text-muted-foreground">· {who(a.created_by)}</span>}
                </div>
                {a.summary_notes && <p className="text-sm text-muted-foreground mt-1 line-clamp-3">{a.summary_notes}</p>}
              </div>
              <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => openEdit(a)}>
                <Pencil className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{editing ? "Edit Assessment" : "Add Assessment"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Assessment Type *</Label>
              <Select value={form.assessment_type} onValueChange={v => setForm({ ...form, assessment_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ASSESSMENT_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Completed Date *</Label>
              <Input type="date" value={form.completed_date} onChange={f("completed_date")} />
            </div>
            <div>
              <Label>Summary Notes</Label>
              <textarea
                className="w-full min-h-[100px] mt-1 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder="Key findings, observations..."
                value={form.summary_notes}
                onChange={f("summary_notes")}
              />
            </div>
            <div>
              <Label>Completed By (optional)</Label>
              <Input value={form.created_by} onChange={f("created_by")} placeholder="Staff or clinician name" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              onClick={() => saveMutation.mutate(form)}
              disabled={!form.assessment_type || !form.completed_date || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : editing ? "Save Changes" : "Add Assessment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}