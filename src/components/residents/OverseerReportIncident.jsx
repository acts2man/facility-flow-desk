import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { residentNameFor } from "@/lib/incidentReports";

const TYPES = ["AWOL (Elopement)", "Hospitalization", "Fall (No Injury)", "Fall (With Injury)", "Injury (Non-Fall)", "Behavioral Outburst", "Medication Error", "Death", "Other"];

// "Report an incident" for the Administrator Overseer, from her resident page. It only records the report: type,
// description and the other residents involved. It never sets a billing signal ("none"), so it cannot touch billing.
// The home is the one the resident actually lives in (facility from the page's assignment chain, then its care_home row).
export default function OverseerReportIncident({ residentId, residentName, facilityId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ incident_type: "", description: "", involved: [] });

  const { data: residents = [] } = useQuery({
    queryKey: ["overseer-incident-residents"],
    queryFn: () => base44.entities.Resident.filter({ status: "active" }),
    enabled: open,
    staleTime: 60000,
  });

  // incident_report.care_home_id holds the care_home row id (what the care-home Incidents tab filters on), not the facility id.
  const { data: careHomeId } = useQuery({
    queryKey: ["care-home-id-for-facility", facilityId],
    queryFn: async () => (await base44.entities.CareHome.filter({ facility_id: facilityId }))[0]?.id || null,
    enabled: !!facilityId,
    staleTime: 300000,
  });

  const save = useMutation({
    mutationFn: () => base44.entities.IncidentReport.create({
      client_profile_id: residentId,
      involved_resident_ids: form.involved,
      care_home_id: careHomeId,
      incident_type: form.incident_type,
      description: form.description.trim(),
      status: "Open",
      billing_signal: "none",
      reported_by: actualUser?.email || undefined,
      reported_at: new Date().toISOString(),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents-by-resident"] });
      toast({ title: "Incident reported", description: residentName ? `For ${residentName}` : undefined });
      setOpen(false);
      setForm({ incident_type: "", description: "", involved: [] });
    },
    onError: (err) => toast({ title: "Could not save", description: err.message, variant: "destructive" }),
  });

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={!careHomeId} title={careHomeId ? undefined : "This resident has no home on record"}>
        Report an incident
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Report an incident{residentName ? ` - ${residentName}` : ""}</DialogTitle></DialogHeader>
          <div className="space-y-3 py-2 max-h-[70vh] overflow-y-auto">
            <div>
              <Label className="text-xs mb-1 block">Incident type *</Label>
              <Select value={form.incident_type} onValueChange={(v) => setForm((p) => ({ ...p, incident_type: v }))}>
                <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>{TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs mb-1 block">What happened *</Label>
              <textarea rows={4} className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
                value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Also involved (other residents this report is about)</Label>
              <div className="flex flex-wrap gap-1 mb-1">
                {form.involved.map((rid) => (
                  <button key={rid} type="button" className="text-xs rounded bg-muted px-2 py-0.5" title="Remove"
                    onClick={() => setForm((p) => ({ ...p, involved: p.involved.filter((x) => x !== rid) }))}>
                    {residentNameFor(rid, residents) || "Resident"} ×
                  </button>
                ))}
              </div>
              <Select value="" onValueChange={(v) => setForm((p) => (p.involved.includes(v) ? p : { ...p, involved: [...p.involved, v] }))}>
                <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Add another resident..." /></SelectTrigger>
                <SelectContent>
                  {residents.filter((r) => r.id !== residentId && !form.involved.includes(r.id)).map((r) => (
                    <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!form.incident_type || form.description.trim().length < 3 || save.isPending} onClick={() => save.mutate()}>Save report</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
