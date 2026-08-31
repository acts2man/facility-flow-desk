import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, ChevronUp, ChevronDown, Clock } from "lucide-react";

const OWNER_ROLES = [
  { value: "rsc", label: "RSC" },
  { value: "resident", label: "Resident" },
  { value: "accountant", label: "Accountant" },
  { value: "ceps", label: "CEPS" },
  { value: "ssa", label: "SSA" },
];
const OWNER_ROLE_LABELS = Object.fromEntries(OWNER_ROLES.map(o => [o.value, o.label]));

const EMPTY_PATHWAY = { key: "", name: "", description: "", is_active: true, sort_order: 100 };
const EMPTY_STEP = {
  name: "", owner_role: "rsc", instructions: "", expected_days: "",
  is_wait_step: false, is_required: true, is_active: true,
};

/**
 * Settings > Income Pathways — the pathway and step templates.
 *
 * This screen is the point of the feature: adding, rewording or reordering a
 * step must never take a code change or a PR. Templates are copied into
 * resident_income_step at the moment start_income_pathway() runs, so edits here
 * affect pathways started AFTER the edit — a resident already mid-pathway keeps
 * the wording they started with.
 */
export default function IncomePathwaySettings() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState(null);
  const [pathwayOpen, setPathwayOpen] = useState(false);
  const [editingPathway, setEditingPathway] = useState(null);
  const [pathwayForm, setPathwayForm] = useState(EMPTY_PATHWAY);
  const [stepOpen, setStepOpen] = useState(false);
  const [editingStep, setEditingStep] = useState(null);
  const [stepForm, setStepForm] = useState(EMPTY_STEP);

  const { data: pathways = [], isLoading } = useQuery({
    queryKey: ["income-pathways-admin"],
    queryFn: () => base44.entities.IncomePathway.list("sort_order"),
  });

  const { data: allSteps = [] } = useQuery({
    queryKey: ["income-pathway-steps"],
    queryFn: () => base44.entities.IncomePathwayStep.list("step_number"),
  });

  const selected = useMemo(
    () => pathways.find(p => p.id === selectedId) || pathways[0] || null,
    [pathways, selectedId],
  );

  const steps = useMemo(
    () => allSteps
      .filter(s => s.pathway_id === selected?.id)
      .sort((a, b) => a.step_number - b.step_number),
    [allSteps, selected],
  );

  const invalidatePathways = () => qc.invalidateQueries({ queryKey: ["income-pathways-admin"] });
  const invalidateSteps = () => qc.invalidateQueries({ queryKey: ["income-pathway-steps"] });

  const savePathwayMutation = useMutation({
    mutationFn: (data) => {
      const payload = {
        name: (data.name || "").trim(),
        description: (data.description || "").trim() || null,
        is_active: data.is_active !== false,
        sort_order: Number(data.sort_order) || 0,
      };
      if (!payload.name) throw new Error("A pathway name is required");
      if (editingPathway) return base44.entities.IncomePathway.update(editingPathway.id, payload);
      // `key` is what start_income_pathway() looks a pathway up by, so it is
      // set once at creation and never edited afterwards.
      const key = (data.key || "").trim();
      if (!key) throw new Error("A pathway key is required");
      return base44.entities.IncomePathway.create({ ...payload, key });
    },
    onSuccess: () => {
      invalidatePathways();
      setPathwayOpen(false);
      setEditingPathway(null);
      setPathwayForm(EMPTY_PATHWAY);
      toast({ title: editingPathway ? "Pathway updated" : "Pathway created" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const saveStepMutation = useMutation({
    mutationFn: (data) => {
      const payload = {
        name: (data.name || "").trim(),
        owner_role: data.owner_role,
        instructions: (data.instructions || "").trim() || null,
        expected_days: data.expected_days === "" || data.expected_days === null
          ? null
          : Number(data.expected_days),
        is_wait_step: !!data.is_wait_step,
        is_required: data.is_required !== false,
        is_active: data.is_active !== false,
      };
      if (!payload.name) throw new Error("A step name is required");
      if (editingStep) return base44.entities.IncomePathwayStep.update(editingStep.id, payload);
      const nextNumber = steps.reduce((max, s) => Math.max(max, s.step_number || 0), 0) + 1;
      return base44.entities.IncomePathwayStep.create({
        ...payload,
        pathway_id: selected.id,
        step_number: nextNumber,
      });
    },
    onSuccess: () => {
      invalidateSteps();
      setStepOpen(false);
      setEditingStep(null);
      setStepForm(EMPTY_STEP);
      toast({ title: editingStep ? "Step updated" : "Step added" });
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const toggleStepActiveMutation = useMutation({
    mutationFn: ({ id, is_active }) => base44.entities.IncomePathwayStep.update(id, { is_active }),
    onSuccess: invalidateSteps,
    onError: (err) => toast({ title: "Update failed", description: err.message, variant: "destructive" }),
  });

  // Reorder by swapping step_number with the neighbour, so the column stays a
  // dense 1..N sequence and no other row has to move.
  const reorderMutation = useMutation({
    mutationFn: async ({ step, direction }) => {
      const index = steps.findIndex(s => s.id === step.id);
      const neighbour = steps[direction === "up" ? index - 1 : index + 1];
      if (!neighbour) return;
      await base44.entities.IncomePathwayStep.update(step.id, { step_number: neighbour.step_number });
      await base44.entities.IncomePathwayStep.update(neighbour.id, { step_number: step.step_number });
    },
    onSuccess: invalidateSteps,
    onError: (err) => toast({ title: "Reorder failed", description: err.message, variant: "destructive" }),
  });

  const openNewPathway = () => { setEditingPathway(null); setPathwayForm(EMPTY_PATHWAY); setPathwayOpen(true); };
  const openEditPathway = (p) => {
    setEditingPathway(p);
    setPathwayForm({
      key: p.key || "",
      name: p.name || "",
      description: p.description || "",
      is_active: p.is_active !== false,
      sort_order: p.sort_order ?? 100,
    });
    setPathwayOpen(true);
  };

  const openNewStep = () => { setEditingStep(null); setStepForm(EMPTY_STEP); setStepOpen(true); };
  const openEditStep = (s) => {
    setEditingStep(s);
    setStepForm({
      name: s.name || "",
      owner_role: s.owner_role || "rsc",
      instructions: s.instructions || "",
      expected_days: s.expected_days ?? "",
      is_wait_step: !!s.is_wait_step,
      is_required: s.is_required !== false,
      is_active: s.is_active !== false,
    });
    setStepOpen(true);
  };

  return (
    <div className="p-6">
      <PageHeader
        title="Income Pathways"
        description="Templates for the income-establishment workflow. Adding or rewording a step here takes effect on pathways started afterwards — no code change needed."
      >
        <Button onClick={openNewPathway}><Plus className="w-4 h-4 mr-1.5" />New Pathway</Button>
      </PageHeader>

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4">
        {/* Pathways */}
        <Card className="h-fit">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Pathways</CardTitle></CardHeader>
          <CardContent className="space-y-1">
            {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
            {!isLoading && pathways.length === 0 && (
              <p className="text-sm text-muted-foreground">No pathways yet.</p>
            )}
            {pathways.map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`w-full text-left rounded-md px-3 py-2 text-sm transition ${
                  selected?.id === p.id ? "bg-muted font-medium" : "hover:bg-muted/60"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate">{p.name}</span>
                  {p.is_active === false && (
                    <Badge variant="outline" className="text-[10px]">Inactive</Badge>
                  )}
                </span>
                <span className="block text-xs text-muted-foreground font-mono">{p.key}</span>
              </button>
            ))}
          </CardContent>
        </Card>

        {/* Steps for the selected pathway */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <CardTitle className="text-base">{selected?.name || "Select a pathway"}</CardTitle>
                {selected?.description && (
                  <p className="text-sm text-muted-foreground mt-0.5">{selected.description}</p>
                )}
              </div>
              {selected && (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => openEditPathway(selected)}>
                    <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit Pathway
                  </Button>
                  <Button size="sm" onClick={openNewStep}>
                    <Plus className="w-3.5 h-3.5 mr-1.5" />Add Step
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {!selected && <p className="text-sm text-muted-foreground">Pick a pathway on the left.</p>}
            {selected && steps.length === 0 && (
              <p className="text-sm text-muted-foreground">This pathway has no steps yet.</p>
            )}
            {steps.map((step, i) => (
              <div key={step.id} className="flex gap-3 py-3 border-b last:border-0">
                <div className="shrink-0 flex flex-col items-center gap-1">
                  <span className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-xs font-semibold">
                    {step.step_number}
                  </span>
                  <div className="flex flex-col">
                    <button
                      type="button"
                      aria-label="Move up"
                      disabled={i === 0 || reorderMutation.isPending}
                      onClick={() => reorderMutation.mutate({ step, direction: "up" })}
                      className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      disabled={i === steps.length - 1 || reorderMutation.isPending}
                      onClick={() => reorderMutation.mutate({ step, direction: "down" })}
                      className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium">{step.name}</span>
                    <Badge variant="outline" className="text-[10px] uppercase tracking-wide">
                      {OWNER_ROLE_LABELS[step.owner_role] || step.owner_role}
                    </Badge>
                    {step.is_wait_step && (
                      <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">
                        <Clock className="w-3 h-3 mr-1" />Wait step
                      </Badge>
                    )}
                    {step.is_required === false && (
                      <Badge variant="outline" className="text-[10px]">Optional</Badge>
                    )}
                    {step.expected_days != null && (
                      <span className="text-xs text-muted-foreground">{step.expected_days} days</span>
                    )}
                  </div>
                  {step.instructions && (
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap">{step.instructions}</p>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-2">
                  <Switch
                    checked={step.is_active !== false}
                    title="Active"
                    onCheckedChange={(v) => toggleStepActiveMutation.mutate({ id: step.id, is_active: v })}
                  />
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEditStep(step)}>
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Pathway editor */}
      <Dialog open={pathwayOpen} onOpenChange={setPathwayOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingPathway ? "Edit Pathway" : "New Pathway"}</DialogTitle>
            {editingPathway && (
              <DialogDescription>
                The key is fixed after creation — it is how a pathway is started.
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Key</Label>
              <Input
                className="mt-1 font-mono"
                placeholder="e.g. ssi_application"
                value={pathwayForm.key}
                disabled={!!editingPathway}
                onChange={e => setPathwayForm(f => ({ ...f, key: e.target.value }))}
              />
            </div>
            <div>
              <Label>Name</Label>
              <Input
                className="mt-1"
                value={pathwayForm.name}
                onChange={e => setPathwayForm(f => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea
                rows={2}
                className="mt-1"
                value={pathwayForm.description}
                onChange={e => setPathwayForm(f => ({ ...f, description: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Sort order</Label>
                <Input
                  type="number"
                  className="mt-1"
                  value={pathwayForm.sort_order}
                  onChange={e => setPathwayForm(f => ({ ...f, sort_order: e.target.value }))}
                />
              </div>
              <div className="flex items-end gap-2 pb-1">
                <Switch
                  checked={pathwayForm.is_active}
                  onCheckedChange={v => setPathwayForm(f => ({ ...f, is_active: v }))}
                />
                <Label>Active</Label>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPathwayOpen(false)}>Cancel</Button>
            <Button onClick={() => savePathwayMutation.mutate(pathwayForm)} disabled={savePathwayMutation.isPending}>
              {savePathwayMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Step editor */}
      <Dialog open={stepOpen} onOpenChange={setStepOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingStep ? "Edit Step" : "Add Step"}</DialogTitle>
            <DialogDescription>
              Changes apply to pathways started after this edit. Residents already partway
              through keep the wording they began with.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Name</Label>
              <Input
                className="mt-1"
                value={stepForm.name}
                onChange={e => setStepForm(f => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label>Owner</Label>
              <Select value={stepForm.owner_role} onValueChange={v => setStepForm(f => ({ ...f, owner_role: v }))}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {OWNER_ROLES.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Instructions</Label>
              <Textarea
                rows={4}
                className="mt-1"
                value={stepForm.instructions}
                onChange={e => setStepForm(f => ({ ...f, instructions: e.target.value }))}
              />
            </div>
            <div>
              <Label>Expected days</Label>
              <Input
                type="number"
                className="mt-1"
                placeholder="Leave blank for no due date"
                value={stepForm.expected_days}
                onChange={e => setStepForm(f => ({ ...f, expected_days: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground mt-1">
                Sets the step's due date when it becomes active.
              </p>
            </div>
            <div className="flex flex-wrap gap-6">
              <div className="flex items-center gap-2">
                <Switch
                  checked={stepForm.is_wait_step}
                  onCheckedChange={v => setStepForm(f => ({ ...f, is_wait_step: v }))}
                />
                <Label>Wait step</Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={stepForm.is_required}
                  onCheckedChange={v => setStepForm(f => ({ ...f, is_required: v }))}
                />
                <Label>Required</Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={stepForm.is_active}
                  onCheckedChange={v => setStepForm(f => ({ ...f, is_active: v }))}
                />
                <Label>Active</Label>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStepOpen(false)}>Cancel</Button>
            <Button
              onClick={() => saveStepMutation.mutate(stepForm)}
              disabled={saveStepMutation.isPending || !selected}
            >
              {saveStepMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
