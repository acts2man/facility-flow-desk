import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Plus, AlertTriangle, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import EmptyState from "@/components/EmptyState";
import { residentNameFor } from "@/lib/incidentReports";
import Lic624Button from "@/components/residents/Lic624Button";
import CareHomeFilesSection from "@/components/carehome/CareHomeFilesSection";

const TYPES = ["AWOL (Elopement)","Hospitalization","Fall (No Injury)","Fall (With Injury)","Injury (Non-Fall)","Behavioral Outburst","Medication Error","Death","Other"];
const STATUSES = ["Open","In Progress","Resolved","Closed","Escalated"];
const BILLING_SIGNALS = ["none","pause_billing","prorate_service","resume_billing"];

const STATUS_COLORS = { Open: "bg-red-100 text-red-700", "In Progress": "bg-yellow-100 text-yellow-700", Resolved: "bg-green-100 text-green-700", Closed: "bg-gray-100 text-gray-600", Escalated: "bg-purple-100 text-purple-700" };

const REQUIRED_STEPS = {
  "AWOL (Elopement)": ["notify_police","notify_family","notify_accounting","pause_billing","document_incident"],
  "Hospitalization": ["notify_family","notify_accounting","upload_er_doc","note_interventions","notify_nurse_doctor"],
  "Fall (With Injury)": ["notify_family","log_vitals","upload_er_doc","note_interventions"],
  "Medication Error": ["notify_nurse_doctor","corrective_action","document_incident"],
  "Death": ["notify_family","notify_licensing","physician_confirmation","close_client_record"],
};
const STEP_LABELS = { notify_police: "Notify Police", notify_family: "Notify Family", notify_accounting: "Notify Accounting", pause_billing: "Pause Billing", notify_licensing: "Notify Licensing", document_incident: "Document Incident", upload_papers: "Upload Necessary Papers", log_vitals: "Log Vitals", upload_er_doc: "Upload ER Documents", note_interventions: "Note Interventions", notify_nurse_doctor: "Notify Nurse/Doctor", corrective_action: "Corrective Action Taken", physician_confirmation: "Physician Confirmation", close_client_record: "Close Client Record" };

function IncidentDialog({ careHome, incident, residents, onClose }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    client_profile_id: incident?.client_profile_id || "",
    incident_type: incident?.incident_type || "",
    description: incident?.description || "",
    status: incident?.status || "Open",
    billing_signal: incident?.billing_signal || "none",
    steps_completed: incident?.steps_completed || {},
    involved_resident_ids: incident?.involved_resident_ids || [],
  });

  const required = REQUIRED_STEPS[form.incident_type] || [];

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        ...form,
        care_home_id: careHome.id,
        steps_taken: required,
        reported_by: "current_user@example.com",
        reported_at: new Date().toISOString(),
      };
      if (incident?.id) await base44.entities.IncidentReport.update(incident.id, payload);
      else await base44.entities.IncidentReport.create(payload);
    },
    onSuccess: () => { qc.invalidateQueries(["incidents", careHome.id]); onClose(); },
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>{incident?.id ? "Edit Incident" : "Report Incident"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4 py-2 max-h-[70vh] overflow-y-auto">
          <div>
            <Label className="text-xs mb-1 block">Resident</Label>
            <Select value={form.client_profile_id} onValueChange={v => setForm(p => ({ ...p, client_profile_id: v }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select resident..." /></SelectTrigger>
              <SelectContent>{residents.map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label className="text-xs mb-1 block">Also involved (other residents this report is about)</Label>
            <div className="flex flex-wrap gap-1 mb-1">
              {form.involved_resident_ids.map(id => (
                <button key={id} type="button" className="text-xs rounded bg-muted px-2 py-0.5" title="Remove"
                  onClick={() => setForm(p => ({ ...p, involved_resident_ids: p.involved_resident_ids.filter(x => x !== id) }))}>
                  {residentNameFor(id, residents) || "Resident"} ×
                </button>
              ))}
            </div>
            <Select value="" onValueChange={v => setForm(p => ({ ...p, involved_resident_ids: p.involved_resident_ids.includes(v) ? p.involved_resident_ids : [...p.involved_resident_ids, v] }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Add another resident..." /></SelectTrigger>
              <SelectContent>{residents.filter(r => r.id !== form.client_profile_id && !form.involved_resident_ids.includes(r.id)).map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs mb-1 block">Incident Type</Label>
            <Select value={form.incident_type} onValueChange={v => setForm(p => ({ ...p, incident_type: v, steps_completed: {} }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select type..." /></SelectTrigger>
              <SelectContent>{TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label className="text-xs mb-1 block">Description *</Label>
            <textarea rows={3} className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none" value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} />
          </div>
          <div>
            <Label className="text-xs mb-1 block">Status</Label>
            <Select value={form.status} onValueChange={v => setForm(p => ({ ...p, status: v }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>{STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs mb-1 block">Billing Signal</Label>
            <Select value={form.billing_signal} onValueChange={v => setForm(p => ({ ...p, billing_signal: v }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>{BILLING_SIGNALS.map(s => <SelectItem key={s} value={s}>{s.replace(/_/g," ")}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {required.length > 0 && (
            <div className="col-span-2">
              <Label className="text-xs mb-2 block font-medium">Required Steps</Label>
              <div className="space-y-2">
                {required.map(step => (
                  <div key={step} className="flex items-center gap-2">
                    <Checkbox checked={!!form.steps_completed[step]} onCheckedChange={v => setForm(p => ({ ...p, steps_completed: { ...p.steps_completed, [step]: !!v } }))} id={step} />
                    <label htmlFor={step} className="text-sm cursor-pointer">{STEP_LABELS[step] || step}</label>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!form.description || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {saveMutation.isPending ? "Saving..." : "Save Incident"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function IncidentsTab({ careHome }) {
  const [dialog, setDialog] = useState(null);
  const { data: incidents = [], isLoading } = useQuery({
    queryKey: ["incidents", careHome?.id],
    queryFn: () => base44.entities.IncidentReport.filter({ care_home_id: careHome.id }, "-reported_at"),
    enabled: !!careHome?.id,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  return (
    <div className="space-y-4">
      <CareHomeFilesSection careHome={careHome} sectionSlug="incidents" />
      <div className="flex justify-between items-center">
        <h3 className="text-sm font-medium">Incidents ({incidents.length})</h3>
        <Button size="sm" onClick={() => setDialog({})}><Plus className="w-3.5 h-3.5 mr-1" />Report Incident</Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : incidents.length === 0 ? (
        <EmptyState icon={AlertTriangle} title="No incidents recorded" description="Report incidents to track them here." />
      ) : (
        <div className="space-y-2">
          {incidents.map(inc => (
            <Card key={inc.id}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge className={`text-xs ${STATUS_COLORS[inc.status] || ""}`}>{inc.status}</Badge>
                    <Badge variant="outline" className="text-xs">{inc.incident_type}</Badge>
                    {inc.billing_paused && <Badge variant="destructive" className="text-xs">Billing Paused</Badge>}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Lic624Button incident={inc} />
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => setDialog(inc)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
                <p className="text-sm mt-2">{inc.description}</p>
                <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
                  <span>Resident: {[residentNameFor(inc.client_profile_id, residents) || "—", ...(inc.involved_resident_ids || []).map(id => residentNameFor(id, residents) || "Resident")].join(", ")}</span>
                  <span>{inc.reported_at ? format(new Date(inc.reported_at), "MMM d, yyyy h:mm a") : "—"}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {dialog !== null && (
        <IncidentDialog careHome={careHome} incident={Object.keys(dialog).length ? dialog : null} residents={residents} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}