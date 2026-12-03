// Overseer resident PCP & Transportation tab (contract v1, Builder C): view and edit.
//
// Reuses the existing PCP edit form (PCPEditForm) and the existing PCP save (saveDialogPcp: same Resident.update
// plus the same alert-resolve passes). PCPSection itself cannot be used: its Edit button is gated by canEditPCP,
// which does not list the overseer role and lives in permissions.js (not ours), so its display is copied here.
//
// HIDDEN on purpose, found in components/residents/TransportationTab.jsx (and the dialogs it opens). The overseer
// sees and edits none of them; src/lib/__tests__/overseerResidentEdits.transport.test.js fails if this file imports
// any of them or mentions a money field:
//   - "Driver rates" button + TransportDriverRatesDialog (driver rates)
//   - TransportPayerDialog, "Set payer" button, "Payer not set" banner, "Paid by ..." badge (payer)
//   - ride_total badge (USD amount), payout_status badge (driver payout)
//   - ride-with-driver form: TransportRideDriverFields (driver, hours, mileage, override total, wheelchair add-on)
//   - private-company / driver appointments cannot be edited here at all (their form is the driver/payer form)
//   - PNI charge refresh (pni-transactions / pni-outstanding-row queries) - only exists for payer / backbill rides
//   - PCS form file upload + the ResidentDocument "pcs_form" mirror (document upload stays on the Documents tab)
//   (DentistSection IS shown for the overseer, view and edit: dentist name, phone, address; no money fields.)
import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, addDays } from "date-fns";
import { base44 } from "@/api/base44Client";
import { Pencil, Stethoscope, Ambulance } from "lucide-react";
import DentistSection from "@/components/residents/DentistSection";
import AddAppointmentButton from "@/components/transportation/AddAppointmentButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { PCPEditForm } from "@/components/residents/PCPSection";
import { PCP_STATUS_MEDICARE, PCP_STATUS_LABELS, medicareChosenDoctor } from "@/lib/pcpStatus";
import { saveDialogPcp } from "@/lib/pcpSave";
import { isPrivateAppointment } from "@/lib/transportationType";
import { TRANSPORT_MODES, STATUS_OPTIONS, PCS_STEPS, APPT_FLOOR_DAYS, buildOverseerAppointmentPayload, overseerCanEditAppointment, formFromAppointment, EMPTY_APPT_FORM } from "@/lib/overseerTransportRules";

const fmtDate = (d, time) => {
  if (!d) return "";
  try { return `${format(new Date(`${d}T12:00:00`), "MMM d, yyyy")}${time ? ` at ${time}` : ""}`; } catch { return d; }
};

const Field = ({ label, children }) => (
  <div><span className="text-xs text-muted-foreground block">{label}</span><span className="text-sm font-medium text-foreground">{children}</span></div>
);

const OVERRIDE_CATEGORY = {
  hospice: "Hospice", external_doctor: "External doctor", family_declined: "Family declined",
  resident_refused: "Resident refused", other: "Other",
};

/** PCP display: the same facts PCPSection shows, with one Edit button. Pure, exported for tests. */
export function OverseerPcpView({ resident, onEdit }) {
  const s = resident.pcp_status || (resident.cheema_pcp === true ? "cheema" : null);
  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Stethoscope className="w-3.5 h-3.5 text-violet-700" />
          <p className="text-sm font-bold text-violet-900 uppercase tracking-wide">Primary Care Physician (PCP)</p>
        </div>
        {onEdit && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-violet-700" onClick={onEdit}>
            <Pencil className="w-3 h-3 mr-1" />Edit
          </Button>
        )}
      </div>
      {!s && <p className="text-xs text-violet-700 italic">No PCP information on file.</p>}
      {s === "cheema" && (
        <div className="space-y-1.5">
          <Field label="PCP Status">Cheema PCP</Field>
          {resident.pcp_address && <Field label="PCP Address">{resident.pcp_address}</Field>}
          {resident.cheema_appt_date
            ? <Field label="First Appointment">{fmtDate(resident.cheema_appt_date, resident.cheema_appt_time)}</Field>
            : <span className="text-sm font-semibold text-destructive">Appointment not yet scheduled</span>}
        </div>
      )}
      {s === "existing" && (
        <div className="space-y-1.5">
          <Field label="PCP Status">Existing PCP</Field>
          {resident.current_pcp_name && <Field label="PCP Name">{resident.current_pcp_name}</Field>}
          {resident.current_pcp_phone && <Field label="PCP Phone">{resident.current_pcp_phone}</Field>}
          {resident.pcp_address && <Field label="PCP Address">{resident.pcp_address}</Field>}
          {resident.pcp_appointment_date
            ? <Field label="Appointment">{fmtDate(resident.pcp_appointment_date, resident.pcp_appointment_time)}</Field>
            : <span className="text-xs text-amber-700">No appointment date on file</span>}
        </div>
      )}
      {s === PCP_STATUS_MEDICARE && (() => {
        const doctor = medicareChosenDoctor(resident);
        return (
          <div className="space-y-1.5">
            <Field label="PCP Status">{PCP_STATUS_LABELS[PCP_STATUS_MEDICARE]}</Field>
            {doctor && (
              <div>
                <span className="text-xs text-muted-foreground block">Chosen doctor</span>
                {doctor.name && <span className="text-sm font-medium block">{doctor.name}</span>}
                {doctor.phone && <span className="text-sm block">{doctor.phone}</span>}
                {doctor.address && <span className="text-sm block">{doctor.address}</span>}
              </div>
            )}
          </div>
        );
      })()}
      {s === "override" && (
        <div className="space-y-1.5">
          <span className="text-sm font-semibold text-destructive">Bypass - No Appointment</span>
          {resident.pcp_override_reason_category && <Field label="Category">{OVERRIDE_CATEGORY[resident.pcp_override_reason_category] || resident.pcp_override_reason_category}</Field>}
          <Field label="Expires">{resident.pcp_override_expires_at ? fmtDate(resident.pcp_override_expires_at) : "Permanent"}</Field>
          {resident.pcp_override_reason && <Field label="Notes">{resident.pcp_override_reason}</Field>}
        </div>
      )}
      {s === "unknown" && <p className="text-sm text-slate-700">PCP status unknown - to investigate.</p>}
    </div>
  );
}

function pcpFormFrom(resident) {
  return {
    pcp_status: resident.pcp_status || (resident.cheema_pcp ? "cheema" : null),
    cheema_appt_date: resident.cheema_appt_date || "",
    cheema_appt_time: resident.cheema_appt_time || "",
    current_pcp_name: resident.current_pcp_name || "",
    current_pcp_phone: resident.current_pcp_phone || "",
    pcp_address: resident.pcp_address || "",
    pcp_appointment_date: resident.pcp_appointment_date || "",
    pcp_appointment_time: resident.pcp_appointment_time || "",
    pcp_override_reason: resident.pcp_override_reason || "",
    pcp_override_reason_category: resident.pcp_override_reason_category || "",
    pcp_override_expires_at: resident.pcp_override_expires_at || "",
  };
}

function PcpBlock({ resident }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(() => pcpFormFrom(resident));
  const save = async () => {
    setSaving(true);
    try {
      await saveDialogPcp(base44, resident, form);
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident", resident.id] });
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <OverseerPcpView resident={resident} onEdit={() => { setForm(pcpFormFrom(resident)); setOpen(true); }} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit Primary Care Physician</DialogTitle></DialogHeader>
          <PCPEditForm pcpForm={form} setPcpForm={setForm} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const STATUS_COLORS = { scheduled: "bg-blue-100 text-blue-700", completed: "bg-emerald-100 text-emerald-700", cancelled: "bg-gray-100 text-gray-600" };
const MODE_LABEL = Object.fromEntries(TRANSPORT_MODES.map((m) => [m.value, m.label]));

/** Appointment list: no amounts, payer, driver or payout fields. Pure, exported for tests. */
export function OverseerAppointmentsView({ appointments = [], onEdit }) {
  if (appointments.length === 0) {
    return <div className="text-center py-10 text-muted-foreground text-sm border rounded-lg">No transportation appointments on file.</div>;
  }
  return (
    <div className="grid gap-3">
      {appointments.map((a) => {
        const ride = isPrivateAppointment(a) || !!a.driver_id;
        const pcsDone = PCS_STEPS.filter(([k]) => a[k]).length;
        return (
          <Card key={a.id} className="border">
            <CardHeader className="pb-2 flex flex-row items-start justify-between">
              <div className="flex items-center gap-2 flex-wrap">
                <CardTitle className="text-base flex items-center gap-1.5">
                  <Ambulance className="w-4 h-4 text-sky-700" />
                  {a.appointment_date ? fmtDate(a.appointment_date, a.appointment_time) : "No date"}
                </CardTitle>
                {ride ? (
                  <Badge className="bg-amber-50 text-amber-800 border border-amber-200 text-xs">Ride with our driver</Badge>
                ) : (
                  <>
                    <Badge className="bg-slate-100 text-slate-700 text-xs">{MODE_LABEL[a.transport_mode] || a.transport_mode}</Badge>
                    <Badge className="bg-gray-100 text-gray-600 text-xs">{a.ambulatory_status === "non_ambulatory" ? "Non-ambulatory" : "Ambulatory"}</Badge>
                  </>
                )}
                <Badge className={`text-xs ${STATUS_COLORS[a.status] || ""}`}>{STATUS_OPTIONS.find((s) => s.value === a.status)?.label || a.status}</Badge>
                {!ride && a.pcs_required && <Badge className="bg-purple-100 text-purple-700 text-xs">PCS {pcsDone}/{PCS_STEPS.length}</Badge>}
              </div>
              {onEdit && overseerCanEditAppointment(a) && (
                <Button size="icon" variant="ghost" className="h-7 w-7" title="Edit appointment" onClick={() => onEdit(a)}><Pencil className="w-3.5 h-3.5" /></Button>
              )}
            </CardHeader>
            <CardContent className="text-sm space-y-1">
              {a.destination && <p><span className="text-muted-foreground">Destination: </span>{a.destination}</p>}
              {a.purpose && <p><span className="text-muted-foreground">Purpose: </span>{a.purpose}</p>}
              {a.notes && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{a.notes}</p>}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

export default function OverseerTransportTab({ resident }) {
  const residentId = resident?.id;
  const qc = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_APPT_FORM);
  const [zipEditing, setZipEditing] = useState(false);
  const [zipDraft, setZipDraft] = useState("");

  const { data: appointments = [], isLoading } = useQuery({
    queryKey: ["transportation-appointments", residentId],
    queryFn: () => base44.entities.ResidentTransportation.filter({ resident_id: residentId }, "-appointment_date"),
    enabled: !!residentId,
  });
  const { data: profiles = [] } = useQuery({
    queryKey: ["transportation-profile", residentId],
    queryFn: () => base44.entities.ResidentTransportationProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const profile = profiles[0] || null;

  const saveZip = useMutation({
    mutationFn: async (zip) => {
      const payload = { resident_id: residentId, motivcare_zip_on_record: zip || undefined };
      return profile
        ? base44.entities.ResidentTransportationProfile.update(profile.id, payload)
        : base44.entities.ResidentTransportationProfile.create(payload);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["transportation-profile", residentId] }); setZipEditing(false); toast({ title: "MotiveCare ZIP saved" }); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const saveAppt = useMutation({
    mutationFn: async () => {
      const payload = buildOverseerAppointmentPayload(form, editing, residentId, new Date());
      return editing
        ? base44.entities.ResidentTransportation.update(editing.id, payload)
        : base44.entities.ResidentTransportation.create(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transportation-appointments", residentId] });
      setDialogOpen(false); setEditing(null); setForm(EMPTY_APPT_FORM);
      toast({ title: editing ? "Appointment updated" : "Appointment added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (!residentId) return null;
  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const minDate = format(addDays(new Date(), APPT_FLOOR_DAYS), "yyyy-MM-dd");

  return (
    <div className="space-y-4">
      <PcpBlock resident={resident} />

      <DentistSection resident={resident} forceCanEdit onUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })} />

      <Card className="border-sky-200 bg-sky-50/40">
        <CardContent className="pt-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <p className="text-sm font-semibold text-sky-900">MotiveCare ZIP on Record</p>
              <p className="text-xs text-muted-foreground">The ZIP MotiveCare has on file for this resident. It may differ from the home address ZIP.</p>
            </div>
            {!zipEditing ? (
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{profile?.motivcare_zip_on_record || "- not set -"}</span>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setZipDraft(profile?.motivcare_zip_on_record || ""); setZipEditing(true); }}>
                  <Pencil className="w-3 h-3 mr-1" />Edit
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input className="h-8 w-32" value={zipDraft} onChange={(e) => setZipDraft(e.target.value)} placeholder="ZIP" />
                <Button size="sm" className="h-8 text-xs" onClick={() => saveZip.mutate(zipDraft)} disabled={saveZip.isPending}>Save</Button>
                <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setZipEditing(false)}>Cancel</Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-between items-center flex-wrap gap-2">
        <h3 className="text-base font-semibold text-foreground">Transportation Appointments</h3>
        <AddAppointmentButton onAdd={() => { setEditing(null); setForm(EMPTY_APPT_FORM); setDialogOpen(true); }} />
      </div>

      <OverseerAppointmentsView appointments={appointments} onEdit={(a) => { setEditing(a); setForm(formFromAppointment(a)); setDialogOpen(true); }} />

      <Dialog open={dialogOpen} onOpenChange={(v) => { setDialogOpen(v); if (!v) setEditing(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing ? "Edit Appointment" : "Add Appointment"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Date *</Label><Input type="date" className="mt-1" min={editing ? undefined : minDate} value={form.appointment_date} onChange={(e) => set({ appointment_date: e.target.value })} /></div>
              <div><Label>Time</Label><Input type="time" className="mt-1" value={form.appointment_time} onChange={(e) => set({ appointment_time: e.target.value })} /></div>
            </div>
            <div><Label>Destination</Label><Input className="mt-1" value={form.destination} onChange={(e) => set({ destination: e.target.value })} /></div>
            <div><Label>Purpose</Label><Input className="mt-1" value={form.purpose} onChange={(e) => set({ purpose: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Mobility</Label>
                <Select value={form.ambulatory_status} onValueChange={(v) => set({ ambulatory_status: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ambulatory">Ambulatory</SelectItem>
                    <SelectItem value="non_ambulatory">Non-ambulatory (requires PCS)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Transport mode</Label>
                <Select value={form.transport_mode} onValueChange={(v) => set({ transport_mode: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>{TRANSPORT_MODES.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => set({ status: v })}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>{STATUS_OPTIONS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {form.ambulatory_status === "non_ambulatory" && (
              <div className="space-y-2 rounded-md border p-3">
                <p className="text-xs font-semibold">PCS steps</p>
                {PCS_STEPS.map(([key, label]) => (
                  <label key={key} className="flex items-center justify-between text-sm">
                    <span>{label}</span>
                    <Switch checked={!!form[key]} onCheckedChange={(v) => set({ [key]: v })} />
                  </label>
                ))}
              </div>
            )}
            <div><Label>Notes</Label><Textarea className="mt-1" rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={() => saveAppt.mutate()} disabled={!form.appointment_date || saveAppt.isPending}>{saveAppt.isPending ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
