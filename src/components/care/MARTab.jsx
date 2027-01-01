import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canManageSensitiveResidentData } from "@/lib/permissions";
import { MAR_LOG_BUTTONS_ENABLED, canOverseerEditMar } from "@/lib/marPhase";
import { Plus, ChevronDown, ChevronUp, CheckCircle2, XCircle, AlertCircle, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import PharmacyCard from "@/components/care/PharmacyCard";
import MedListImportCard from "@/components/care/MedListImportCard";
import MarPrintMenu from "@/components/care/MarPrintMenu";
import MarChecksCard from "@/components/care/MarChecksCard";
import BottleScanCard from "@/components/care/BottleScanCard";
import { MedicationExtraFields, MedicationExtraDetails } from "@/components/care/MedicationExtraFields";
import { MED_EXTRA_DEFAULTS, medFieldsFromRow, buildMedFieldsPayload, omitMedExtras } from "@/lib/medicationFields";
import RepositioningCard from "@/components/care/RepositioningCard";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import useFormDraft from "@/hooks/useFormDraft";
import { draftKey, isDirty } from "@/lib/formDraft";

// Each dialog below keeps what was typed on this device as it is typed (a draft per login and record), brings it back when the
// dialog is opened again, and closes only with the X or Cancel (a tap outside or Escape does nothing). If text was typed,
// closing asks "Discard?". Tablets are treated like desktop, so this holds at every width.
function useDialogDraft({ open, scope, recordId, form, setForm, initial }) {
  const { actualUser } = useAuth();
  const key = open ? draftKey([actualUser?.id || actualUser?.email || "", scope, recordId]) : null;
  const draft = useFormDraft(key, form, { enabled: open, initial, isDirty });
  const restore = draft.restore;
  useEffect(() => {
    if (!open) return;
    const saved = restore();
    setForm(saved ? { ...initial, ...saved } : initial);
  }, [open]);
  return draft;
}

const LOG_STATUS = {
  given:   { label: "Given",   color: "bg-emerald-50 text-emerald-700 border-emerald-200", icon: CheckCircle2 },
  missed:  { label: "Missed",  color: "bg-amber-50 text-amber-700 border-amber-200",       icon: AlertCircle },
  refused: { label: "Refused", color: "bg-red-50 text-red-700 border-red-200",             icon: XCircle },
};

const emptyMed = { medication_name: "", dosage: "", frequency: "", route: "oral", prescribing_physician: "", start_date: "", end_date: "", status: "active", ...MED_EXTRA_DEFAULTS };
const emptyLog = { administered_by: "", administered_at: "", status: "given", notes: "" };

function LogAdminDialog({ open, onOpenChange, medicationId, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(emptyLog);
  const draft = useDialogDraft({ open, scope: "mar-log", recordId: medicationId, form, setForm, initial: emptyLog });
  const guard = useDiscardGuard({
    dirty: open && isDirty(form, emptyLog),
    onDiscard: () => { draft.clear(); setForm(emptyLog); onOpenChange(false); },
  });

  const logMutation = useMutation({
    mutationFn: () => base44.entities.MedicationLog.create({
      medication_id: medicationId,
      resident_id: residentId,
      administered_by: form.administered_by,
      administered_at: form.administered_at || new Date().toISOString(),
      status: form.status,
      ...(form.notes ? { notes: form.notes } : {}),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-logs", medicationId] });
      draft.clear();
      setForm(emptyLog);
      onOpenChange(false);
      toast({ title: "Log recorded" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <>
    <Dialog open={open} onOpenChange={(o) => { if (!o) guard.requestClose(); }}>
      <DialogContent className="max-w-sm" {...BLOCK_OUTSIDE_CLOSE}>
        <DialogHeader><DialogTitle>Log Administration</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Administered By *</Label>
            <Input value={form.administered_by} onChange={e => setForm({ ...form, administered_by: e.target.value })} placeholder="Staff name" />
          </div>
          <div>
            <Label>Date & Time</Label>
            <Input type="datetime-local" value={form.administered_at} onChange={e => setForm({ ...form, administered_at: e.target.value })} />
            <p className="text-xs text-muted-foreground mt-1">Leave blank to use current time.</p>
          </div>
          <div>
            <Label>Status</Label>
            <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="given">Given</SelectItem>
                <SelectItem value="missed">Missed</SelectItem>
                <SelectItem value="refused">Refused</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Any notes..." />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={guard.requestClose}>Cancel</Button>
          <Button onClick={() => logMutation.mutate()} disabled={!form.administered_by || logMutation.isPending}>
            {logMutation.isPending ? "Saving..." : "Record"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {guard.prompt}
    </>
  );
}

// Shared medication form fields — used by both the Add and Edit dialogs so the
// field set never drifts. `showStatus` adds the active/discontinued selector
// (Edit only; new meds default to active).
function MedicationFormFields({ form, setForm, showStatus = false }) {
  const f = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  return (
    <div className="space-y-3">
      <div>
        <Label>Medication Name *</Label>
        <Input value={form.medication_name} onChange={f("medication_name")} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Dosage *</Label><Input value={form.dosage} onChange={f("dosage")} placeholder="e.g. 10mg" /></div>
        <div><Label>Frequency *</Label><Input value={form.frequency} onChange={f("frequency")} placeholder="e.g. Twice daily" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Route *</Label>
          <Select value={form.route} onValueChange={v => setForm({ ...form, route: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {["oral","injection","topical","inhaled","sublingual","rectal","transdermal","other"].map(r => (
                <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div><Label>Prescribing Physician</Label><Input value={form.prescribing_physician} onChange={f("prescribing_physician")} placeholder="Dr. name" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Start Date *</Label><Input type="date" value={form.start_date} onChange={f("start_date")} /></div>
        <div><Label>End Date</Label><Input type="date" value={form.end_date} onChange={f("end_date")} /></div>
      </div>
      <MedicationExtraFields form={form} setForm={setForm} />
      {showStatus && (
        <div>
          <Label>Status</Label>
          <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="discontinued">Discontinued</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

function medToForm(med) {
  if (!med) return emptyMed;
  return {
    medication_name: med.medication_name || "",
    dosage: med.dosage || "",
    frequency: med.frequency || "",
    route: med.route || "oral",
    prescribing_physician: med.prescribing_physician || "",
    start_date: med.start_date || "",
    end_date: med.end_date || "",
    status: med.status || "active",
    ...medFieldsFromRow(med),
  };
}

// Edit an existing medication. Pre-fills from `med`; allows changing status
// (active <-> discontinued) and applies the same blank-date guard as create.
function MedicationEditDialog({ open, onOpenChange, med, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(emptyMed);
  const initial = medToForm(med);
  // The start is the medication as saved; a restored draft is laid over it when the dialog opens.
  const draft = useDialogDraft({ open, scope: "mar-edit-med", recordId: med?.id, form, setForm, initial });
  const guard = useDiscardGuard({
    dirty: open && isDirty(form, initial),
    onDiscard: () => { draft.clear(); setForm(initial); onOpenChange(false); },
  });

  const saveMutation = useMutation({
    mutationFn: () => base44.entities.Medication.update(med.id, {
      medication_name: form.medication_name,
      dosage: form.dosage,
      frequency: form.frequency,
      route: form.route,
      prescribing_physician: form.prescribing_physician,
      status: form.status,
      // Blank dates must be null, not "" — a Postgres date column rejects "".
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      // Only the new columns that have a value (or that the row already held) are named, so a save that touches none of them
      // writes exactly what it wrote before the columns existed.
      ...buildMedFieldsPayload(form, med),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications", residentId] });
      draft.clear();
      onOpenChange(false);
      toast({ title: "Medication updated" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <>
    <Dialog open={open} onOpenChange={(o) => { if (!o) guard.requestClose(); }}>
      <DialogContent className="max-w-lg" {...BLOCK_OUTSIDE_CLOSE}>
        <DialogHeader><DialogTitle>Edit Medication</DialogTitle></DialogHeader>
        <MedicationFormFields form={form} setForm={setForm} showStatus />
        <DialogFooter>
          <Button variant="outline" onClick={guard.requestClose}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!form.medication_name || !form.dosage || !form.frequency || !form.route || !form.start_date || saveMutation.isPending}
          >
            {saveMutation.isPending ? "Saving..." : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {guard.prompt}
    </>
  );
}

function MedicationRow({ med, residentId, canManage, canEditMed }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const { data: logs = [] } = useQuery({
    queryKey: ["med-logs", med.id],
    queryFn: () => base44.entities.MedicationLog.filter({ medication_id: med.id }, "-created_date"),
    enabled: expanded,
  });

  const deleteMedMutation = useMutation({
    mutationFn: () => base44.entities.Medication.delete(med.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications", residentId] });
      toast({ title: "Medication deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteLogMutation = useMutation({
    mutationFn: (logId) => base44.entities.MedicationLog.delete(logId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["med-logs", med.id] });
      toast({ title: "Log deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Card className={med.status === "discontinued" ? "opacity-60" : ""}>
      <CardHeader className="pb-0 pt-4 px-4 max-md:pb-3">
        <div className="flex items-start gap-3 justify-between">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-sm">{med.medication_name}</span>
              {med.status === "discontinued" && <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500">Discontinued</Badge>}
            </div>
            <div className="flex items-center gap-3 mt-1 flex-wrap text-xs text-muted-foreground">
              <span>{med.dosage}</span>
              <span className="max-md:hidden">·</span>
              <span>{med.frequency}</span>
              <span className="max-md:hidden">·</span>
              <span className="capitalize">{med.route}</span>
              {med.prescribing_physician && <><span className="max-md:hidden">·</span><span>Dr. {med.prescribing_physician}</span></>}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {MAR_LOG_BUTTONS_ENABLED && med.status === "active" && (
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setLogOpen(true)}>
                <Plus className="w-3 h-3 mr-1" />Log
              </Button>
            )}
            {canEditMed && (
              <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit medication" onClick={() => setEditOpen(true)}>
                <Pencil className="w-3.5 h-3.5" />
              </Button>
            )}
            {canManage && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-destructive"
                title="Delete medication"
                disabled={deleteMedMutation.isPending}
                onClick={() => { if (window.confirm("Delete this medication? This cannot be undone.")) deleteMedMutation.mutate(); }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            )}
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setExpanded(!expanded)}>
              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="px-4 pt-3 pb-4">
          <div className="text-xs text-muted-foreground mb-3">
            Started: {med.start_date ? format(new Date(med.start_date), "MMM d, yyyy") : "—"}
            {med.end_date && ` · Ends: ${format(new Date(med.end_date), "MMM d, yyyy")}`}
          </div>
          <MedicationExtraDetails med={med} />
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Recent Logs</p>
          {logs.length === 0 ? (
            <p className="text-xs text-muted-foreground italic">No administration logs yet.</p>
          ) : (
            <div className="space-y-1.5">
              {logs.slice(0, 10).map(log => {
                const cfg = LOG_STATUS[log.status] || LOG_STATUS.given;
                const Icon = cfg.icon;
                return (
                  <div key={log.id} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${cfg.color}`}>
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-medium">{cfg.label}</span>
                    <span className="text-muted-foreground ml-auto">
                      {log.administered_at ? format(new Date(log.administered_at), "MMM d, h:mm a") : "—"}
                    </span>
                    {log.administered_by && <span className="text-muted-foreground">· {log.administered_by}</span>}
                    {log.notes && <span className="text-muted-foreground truncate max-w-[120px]">· {log.notes}</span>}
                    {canManage && (
                      <button
                        type="button"
                        className="ml-1 shrink-0 text-destructive/70 hover:text-destructive disabled:opacity-50"
                        title="Delete log"
                        disabled={deleteLogMutation.isPending}
                        onClick={() => { if (window.confirm("Delete this administration log? This cannot be undone.")) deleteLogMutation.mutate(log.id); }}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      )}

      <LogAdminDialog open={logOpen} onOpenChange={setLogOpen} medicationId={med.id} residentId={residentId} />
      {canEditMed && (
        <MedicationEditDialog open={editOpen} onOpenChange={setEditOpen} med={med} residentId={residentId} />
      )}
    </Card>
  );
}

export default function MARTab({ residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Permission gates use the REAL identity, never the impersonated one.
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = canManageSensitiveResidentData(actualFunctionalRole, actualUser?.role);
  // Administrator Overseer may add and edit medications for residents in her own and covered homes (owner decision 2027-01-01;
  // the database enforces the homes and records who, when and the old values). She never deletes one and never logs a dose.
  const isOverseer = actualFunctionalRole === "home_overseer";
  const canEditMed = canManage || (isOverseer && canOverseerEditMar());
  const canAddMed = !isOverseer || canOverseerEditMar();
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState(emptyMed);
  const addDraft = useDialogDraft({ open: addOpen, scope: "mar-add-med", recordId: residentId, form, setForm, initial: emptyMed });
  const addGuard = useDiscardGuard({
    dirty: addOpen && isDirty(form, emptyMed),
    onDiscard: () => { addDraft.clear(); setForm(emptyMed); setAddOpen(false); },
  });
  const [showDiscontinued, setShowDiscontinued] = useState(false);

  const { data: medications = [], isLoading } = useQuery({
    queryKey: ["medications", residentId],
    queryFn: () => base44.entities.Medication.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });

  const addMutation = useMutation({
    mutationFn: () => base44.entities.Medication.create({
      ...omitMedExtras(form),
      ...buildMedFieldsPayload(form),
      resident_id: residentId,
      // Blank dates must be null, not "" — a Postgres date column rejects "".
      // end_date blank = ongoing medication. start_date is required by the
      // Save guard, but null-guard it defensively too.
      start_date: form.start_date || null,
      end_date: form.end_date || null,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications", residentId] });
      addDraft.clear();
      setForm(emptyMed);
      setAddOpen(false);
      toast({ title: "Medication added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const active = medications.filter(m => m.status === "active");
  const discontinued = medications.filter(m => m.status === "discontinued");

  return (
    <div className="space-y-4">
      <PharmacyCard residentId={residentId} />
      <MedListImportCard residentId={residentId} />
      <MarChecksCard medications={active} />
      <BottleScanCard residentId={residentId} medications={medications} canEdit={canManage} />
      <RepositioningCard residentId={residentId} />
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">{active.length} active medication{active.length !== 1 ? "s" : ""}</span>
        <span className="ml-auto"><MarPrintMenu residentId={residentId} medications={active} /></span>
        {canAddMed && (
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="w-3.5 h-3.5 mr-1.5" />Add Medication
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : active.length === 0 && discontinued.length === 0 ? (
        <div className="text-center py-10 text-muted-foreground text-sm">No medications on record.</div>
      ) : (
        <>
          <div className="space-y-3">
            {active.map(med => <MedicationRow key={med.id} med={med} residentId={residentId} canManage={canManage} canEditMed={canEditMed} />)}
          </div>

          {discontinued.length > 0 && (
            <div>
              <button
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => setShowDiscontinued(!showDiscontinued)}
              >
                {showDiscontinued ? "Hide" : "Show"} {discontinued.length} discontinued
              </button>
              {showDiscontinued && (
                <div className="space-y-3 mt-3">
                  {discontinued.map(med => <MedicationRow key={med.id} med={med} residentId={residentId} canManage={canManage} canEditMed={canEditMed} />)}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Add Medication Dialog */}
      <Dialog open={addOpen} onOpenChange={(o) => { if (o) setAddOpen(true); else addGuard.requestClose(); }}>
        <DialogContent className="max-w-lg" {...BLOCK_OUTSIDE_CLOSE}>
          <DialogHeader><DialogTitle>Add Medication</DialogTitle></DialogHeader>
          <MedicationFormFields form={form} setForm={setForm} />
          <DialogFooter>
            <Button variant="outline" onClick={addGuard.requestClose}>Cancel</Button>
            <Button
              onClick={() => addMutation.mutate()}
              disabled={!form.medication_name || !form.dosage || !form.frequency || !form.route || !form.start_date || addMutation.isPending}
            >
              {addMutation.isPending ? "Saving..." : "Add Medication"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {addGuard.prompt}
    </div>
  );
}