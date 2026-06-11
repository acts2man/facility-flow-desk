import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { base44 } from "@/api/base44Client";
import HealthFlagsSection from "@/components/residents/HealthFlagsSection";
import PCPBypassReviewedBanner from "@/components/alerts/PCPBypassReviewedBanner";
import { calcAge } from "@/lib/residentStatus";
import { format, parseISO } from "date-fns";
import { User, Phone, Mail, Calendar, Building2, Tag, Pencil, Stethoscope, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canManageSensitiveResidentData } from "@/lib/permissions";

const RP_RELATIONSHIPS = [
  { value: "conservator", label: "Conservator" },
  { value: "mother", label: "Mother" },
  { value: "father", label: "Father" },
  { value: "daughter", label: "Daughter" },
  { value: "son", label: "Son" },
  { value: "sister", label: "Sister" },
  { value: "brother", label: "Brother" },
  { value: "aunt", label: "Aunt" },
  { value: "uncle", label: "Uncle" },
  { value: "niece", label: "Niece" },
  { value: "nephew", label: "Nephew" },
  { value: "spouse", label: "Spouse" },
  { value: "guardian", label: "Guardian" },
  { value: "other", label: "Other" },
];

function InfoRow({ icon: IconComponent, label, value }) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2 text-sm">
      {IconComponent && <IconComponent className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />}
      <div className="min-w-0">
        <span className="text-muted-foreground text-xs block">{label}</span>
        <span className="font-medium text-foreground">{value}</span>
      </div>
    </div>
  );
}

export default function ResidentOverviewCard({ resident, activeFacility, activeRoom, activeBed, activeAssignment, activeBillingProfile }) {
  // Permission gate uses the REAL identity, never the impersonated one.
  // Editing PCP status/appointment/override is admin/management-only (incl.
  // RSC); the read-only PCP display stays visible to everyone.
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = canManageSensitiveResidentData(actualFunctionalRole, actualUser?.role);
  const [editRPOpen, setEditRPOpen] = useState(false);
  const [editPCPOpen, setEditPCPOpen] = useState(false);
  const [editCINOpen, setEditCINOpen] = useState(false);
  const [cinValue, setCINValue] = useState(resident.medi_cal_cin || "");
  const [savingCIN, setSavingCIN] = useState(false);
  const [rpForm, setRpForm] = useState({
    responsible_party_name: resident.responsible_party_name || "",
    responsible_party_phone: resident.responsible_party_phone || "",
    responsible_party_email: resident.responsible_party_email || "",
    responsible_party_relationship: resident.responsible_party_relationship || "",
    responsible_party_relationship_other: resident.responsible_party_relationship_other || "",
  });
  const [pcpForm, setPcpForm] = useState({
    pcp_status: resident.pcp_status || (resident.cheema_pcp === true ? "cheema" : null),
    cheema_appt_date: resident.cheema_appt_date || "",
    cheema_appt_time: resident.cheema_appt_time || "",
    current_pcp_name: resident.current_pcp_name || "",
    current_pcp_phone: resident.current_pcp_phone || "",
    pcp_appointment_date: resident.pcp_appointment_date || "",
    pcp_appointment_time: resident.pcp_appointment_time || "",
    pcp_override_reason: resident.pcp_override_reason || "",
    pcp_override_reason_category: resident.pcp_override_reason_category || "",
    pcp_override_expires_at: resident.pcp_override_expires_at || "",
  });
  const [saving, setSaving] = useState(false);
  const [savingPCP, setSavingPCP] = useState(false);
  const qc = useQueryClient();

  const handleSaveCIN = async () => {
    setSavingCIN(true);
    await base44.entities.Resident.update(resident.id, { medi_cal_cin: cinValue.trim() || null });
    qc.invalidateQueries({ queryKey: ["residents"] });
    setSavingCIN(false);
    setEditCINOpen(false);
  };

  const handleSaveRP = async () => {
    setSaving(true);
    await base44.entities.Resident.update(resident.id, {
      responsible_party_name: rpForm.responsible_party_name,
      responsible_party_phone: rpForm.responsible_party_phone,
      responsible_party_email: rpForm.responsible_party_email,
      responsible_party_relationship: rpForm.responsible_party_relationship || null,
      responsible_party_relationship_other: rpForm.responsible_party_relationship_other || null,
    });
    qc.invalidateQueries({ queryKey: ["residents"] });
    setSaving(false);
    setEditRPOpen(false);
  };

  const handleSavePCP = async () => {
    setSavingPCP(true);
    const updates = { pcp_status: pcpForm.pcp_status };
    if (pcpForm.pcp_status === "cheema") {
      updates.cheema_pcp = true;
      updates.cheema_appt_date = pcpForm.cheema_appt_date || null;
      updates.cheema_appt_time = pcpForm.cheema_appt_time || null;
    } else if (pcpForm.pcp_status === "existing") {
      updates.cheema_pcp = false;
      updates.current_pcp_name = pcpForm.current_pcp_name || null;
      updates.current_pcp_phone = pcpForm.current_pcp_phone || null;
      updates.pcp_appointment_date = pcpForm.pcp_appointment_date || null;
      updates.pcp_appointment_time = pcpForm.pcp_appointment_time || null;
    } else if (pcpForm.pcp_status === "override") {
      updates.cheema_pcp = false;
      updates.pcp_override_reason = pcpForm.pcp_override_reason || null;
      updates.pcp_override_reason_category = pcpForm.pcp_override_reason_category || null;
      updates.pcp_override_expires_at = pcpForm.pcp_override_expires_at || null;
      // Audit attribution — previously missing from this code path.
      let userEmail = "staff";
      try {
        const u = await base44.auth.me();
        userEmail = u?.email || u?.full_name || "staff";
      } catch { /* ignore */ }
      updates.pcp_override_by = userEmail;
      updates.pcp_override_date = new Date().toISOString();
      updates.pcp_override_resolved_at = null;
    }
    await base44.entities.Resident.update(resident.id, updates);

    // If the resident is moving OFF "unknown" (i.e. status now set to anything
    // other than null/unknown), resolve any open pcp_unknown_at_import alert
    // for them. Wrapped per-record so a resolve failure cannot block the save.
    try {
      if (pcpForm.pcp_status && pcpForm.pcp_status !== "unknown") {
        const ck = `pcp_unknown_${resident.id}`;
        const openRows = await base44.entities.SystemAlert
          .filter({ context_key: ck, resolved_at: null })
          .catch(() => []);
        for (const a of openRows || []) {
          try {
            await base44.entities.SystemAlert.update(a.id, {
              resolved_at: new Date().toISOString(),
              resolved_by: 'pcp_status_set',
              resolved_notes: 'PCP status determined via Edit PCP dialog',
            });
          } catch (e) {
            console.warn("[ResidentOverviewCard] resolve pcp_unknown_at_import failed:", e?.message);
          }
        }
      }
    } catch (err) {
      console.warn("[ResidentOverviewCard] pcp_unknown_at_import resolve pass failed (non-blocking):", err);
    }

    qc.invalidateQueries({ queryKey: ["residents"] });
    setSavingPCP(false);
    setEditPCPOpen(false);
  };

  const age = calcAge(resident.date_of_birth);
  const fullName = [resident.first_name, resident.middle_name, resident.last_name].filter(Boolean).join(" ");
  const placementStr = activeFacility
    ? `${activeFacility.name}${activeRoom ? ` · Room ${activeRoom.room_number}` : ""}${activeBed ? ` · Bed ${activeBed.bed_label}` : ""}`
    : null;
  


  return (
    <Card className="overflow-hidden">
      {/* Top banner */}
      <div className="bg-gradient-to-r from-primary/10 to-primary/5 px-6 pt-6 pb-4">
        <div className="flex items-start gap-4">
          {/* Photo or avatar */}
          <div className="shrink-0">
            {resident.profile_image_url ? (
              <img src={resident.profile_image_url} alt={fullName} className="w-16 h-16 rounded-full object-cover border-2 border-white shadow" />
            ) : (
              <div className="w-16 h-16 rounded-full bg-primary/20 flex items-center justify-center border-2 border-white shadow">
                <User className="w-7 h-7 text-primary" />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl font-bold text-foreground">{fullName}</h2>
                  {age !== null && <span className="text-sm text-muted-foreground">Age {age}</span>}
                </div>
              </div>
              {activeFacility?.address && (
                <div className="text-right shrink-0">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide font-semibold mb-0.5">Facility Address</p>
                  <p className="text-sm text-foreground font-medium">{activeFacility.address}</p>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap mt-1.5">
              {/* Placement status: derived from assignments */}
              {activeAssignment && (
                <Badge variant="default" className="text-xs">Placed</Badge>
              ) || (
                <Badge variant="outline" className="text-xs">Unplaced</Badge>
              )}
              {resident.gender && <span className="text-xs text-muted-foreground capitalize">{resident.gender}</span>}
              {resident.placement_type && (
                <Badge variant="outline" className="text-xs capitalize">{resident.placement_type.replace("_", " ")}</Badge>
              )}
            </div>
            {activeBillingProfile && (
              <p className="text-xs text-muted-foreground mt-1">
                Payer: <span className="font-medium text-foreground">{activeBillingProfile.payer_name}</span>
              </p>
            )}
            {resident.medi_cal_cin && (
              <div className="flex items-center gap-1.5 mt-1">
                <CreditCard className="w-3 h-3 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">Medi-Cal / CIN #:</span>
                <span className="text-xs font-mono font-semibold text-foreground">{resident.medi_cal_cin}</span>
                <button onClick={() => { setCINValue(resident.medi_cal_cin || ""); setEditCINOpen(true); }} className="ml-1 text-muted-foreground hover:text-foreground transition">
                  <Pencil className="w-3 h-3" />
                </button>
              </div>
            )}
            {!resident.medi_cal_cin && (
              <button onClick={() => { setCINValue(""); setEditCINOpen(true); }} className="text-xs text-muted-foreground hover:text-foreground mt-1 flex items-center gap-1 underline underline-offset-2">
                <CreditCard className="w-3 h-3" />Add Medi-Cal / CIN #
              </button>
            )}
          </div>
        </div>
      </div>

      <CardContent className="pt-4 pb-5 space-y-5">
        {/* Key info grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
          <InfoRow icon={Building2} label="Current Placement" value={placementStr} />
          <InfoRow icon={Calendar} label="Move-In Date" value={resident.move_in_date ? format(parseISO(resident.move_in_date), "MMM d, yyyy") : null} />
          <InfoRow icon={Tag} label="LLC ID" value={resident.llc_id || null} />
          <InfoRow icon={Calendar} label="Date of Birth" value={resident.date_of_birth ? format(parseISO(resident.date_of_birth), "MMM d, yyyy") : null} />
          {activeAssignment?.start_date && (
            <InfoRow icon={Calendar} label="Assigned Since" value={format(parseISO(activeAssignment.start_date), "MMM d, yyyy")} />
          )}
          {resident.primary_diagnosis && (
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground mb-0.5">Primary Diagnosis</p>
              <p className="text-sm font-medium">{resident.primary_diagnosis}</p>
            </div>
          )}
          {resident.health_summary && (
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground mb-0.5">Health Summary</p>
              <p className="text-sm text-muted-foreground">{resident.health_summary}</p>
            </div>
          )}
        </div>

        {/* Health Flags */}
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Health Flags</p>
          <HealthFlagsSection residentId={resident.id} />
        </div>

        <PCPBypassReviewedBanner resident={resident} />

        {/* Primary Care Section — always visible */}
        <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Stethoscope className="w-3.5 h-3.5 text-violet-700" />
              <p className="text-sm font-bold text-violet-900 uppercase tracking-wide">Primary Care Physician (PCP)</p>
            </div>
            {canManage && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs text-violet-700 hover:text-violet-900"
                onClick={() => {
                  setPcpForm({
                    pcp_status: resident.pcp_status || (resident.cheema_pcp ? "cheema" : null),
                    cheema_appt_date: resident.cheema_appt_date || "",
                    cheema_appt_time: resident.cheema_appt_time || "",
                    current_pcp_name: resident.current_pcp_name || "",
                    current_pcp_phone: resident.current_pcp_phone || "",
                    pcp_appointment_date: resident.pcp_appointment_date || "",
                    pcp_appointment_time: resident.pcp_appointment_time || "",
                    pcp_override_reason: resident.pcp_override_reason || "",
                  });
                  setEditPCPOpen(true);
                }}
              >
                <Pencil className="w-3 h-3 mr-1" />Edit
              </Button>
            )}
          </div>

          {/* No PCP status yet */}
          {!resident.pcp_status && resident.cheema_pcp === null && resident.cheema_pcp === undefined && (
            <p className="text-xs text-violet-700 italic">No PCP information on file — click Edit to add.</p>
          )}

          {/* CHEEMA */}
          {(resident.pcp_status === "cheema" || (!resident.pcp_status && resident.cheema_pcp === true)) && (
            <div className="space-y-1.5">
              <div><span className="text-xs text-muted-foreground block">PCP Status</span>
                <span className="text-sm font-semibold text-emerald-700">Cheema PCP</span></div>
              {resident.cheema_appt_date ? (
                <div><span className="text-xs text-muted-foreground block">First Appointment</span>
                  <span className="text-sm font-medium text-foreground">
                    {format(new Date(resident.cheema_appt_date + "T00:00:00"), "MMM d, yyyy")}
                    {resident.cheema_appt_time ? ` at ${resident.cheema_appt_time}` : ""}
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-destructive">⚠ Appointment not yet scheduled</span>
                  {canManage && (
                    <Button size="sm" variant="outline" className="h-6 text-xs border-destructive text-destructive hover:bg-destructive/10"
                      onClick={() => { setPcpForm({ pcp_status: "cheema", cheema_appt_date: "", cheema_appt_time: "", current_pcp_name: "", current_pcp_phone: "", pcp_appointment_date: "", pcp_appointment_time: "", pcp_override_reason: "", pcp_override_reason_category: "", pcp_override_expires_at: "" }); setEditPCPOpen(true); }}>
                      Schedule
                    </Button>
                  )}
                </div>
              )}
              <div><span className="text-xs text-muted-foreground block">Transportation</span>
                <span className="text-xs text-foreground">MotivCare alert sent on activation</span></div>
            </div>
          )}

          {/* EXISTING PCP */}
          {(resident.pcp_status === "existing" || (!resident.pcp_status && resident.cheema_pcp === false && !resident.pcp_override_reason)) && (
            <div className="space-y-1.5">
              <div><span className="text-xs text-muted-foreground block">PCP Status</span>
                <span className="text-sm font-semibold text-amber-700">Existing PCP</span></div>
              {resident.current_pcp_name && <div><span className="text-xs text-muted-foreground block">PCP Name</span>
                <span className="text-sm font-medium text-foreground">{resident.current_pcp_name}</span></div>}
              {resident.current_pcp_phone && <div><span className="text-xs text-muted-foreground block">PCP Phone</span>
                <span className="text-sm font-medium text-foreground">{resident.current_pcp_phone}</span></div>}
              {(resident.pcp_appointment_date) ? (
                <div><span className="text-xs text-muted-foreground block">Appointment</span>
                  <span className="text-sm font-medium text-foreground">
                    {format(new Date(resident.pcp_appointment_date + "T00:00:00"), "MMM d, yyyy")}
                    {resident.pcp_appointment_time ? ` at ${resident.pcp_appointment_time}` : ""}
                  </span>
                </div>
              ) : (
                <span className="text-xs text-amber-700">No appointment date on file</span>
              )}
              <div><span className="text-xs text-muted-foreground block">Transportation</span>
                <span className="text-xs text-foreground">MotivCare alert sent on activation</span></div>
            </div>
          )}

          {/* OVERRIDE */}
          {(resident.pcp_status === "override" || (!resident.pcp_status && resident.pcp_override_reason)) && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-destructive">⚠ Bypass — No Appointment</span>
              </div>
              {resident.pcp_override_reason_category && (
                <div>
                  <span className="text-xs text-muted-foreground block">Category</span>
                  <span className="text-sm text-foreground">
                    {({
                      hospice: "Hospice",
                      external_doctor: "External doctor",
                      family_declined: "Family declined",
                      resident_refused: "Resident refused",
                      other: "Other",
                    })[resident.pcp_override_reason_category] || resident.pcp_override_reason_category}
                  </span>
                </div>
              )}
              <div>
                <span className="text-xs text-muted-foreground block">Expires</span>
                <span className="text-sm text-foreground">
                  {resident.pcp_override_expires_at
                    ? format(new Date(resident.pcp_override_expires_at + "T00:00:00"), "MMM d, yyyy")
                    : "Permanent"}
                </span>
              </div>
              {resident.pcp_override_reason && <div><span className="text-xs text-muted-foreground block">Notes</span>
                <span className="text-sm text-foreground">{resident.pcp_override_reason}</span></div>}
              {resident.pcp_override_by && <div><span className="text-xs text-muted-foreground block">Entered By</span>
                <span className="text-sm text-foreground">{resident.pcp_override_by}</span></div>}
              {resident.pcp_override_date && <div><span className="text-xs text-muted-foreground block">Recorded</span>
                <span className="text-sm text-foreground">{format(new Date(resident.pcp_override_date), "MMM d, yyyy")}</span></div>}
              {canManage && (
                <Button size="sm" className="w-full mt-1 bg-primary hover:bg-primary/90 text-xs"
                  onClick={() => { setPcpForm({ pcp_status: "cheema", cheema_appt_date: "", cheema_appt_time: "", current_pcp_name: "", current_pcp_phone: "", pcp_appointment_date: "", pcp_appointment_time: "", pcp_override_reason: "", pcp_override_reason_category: "", pcp_override_expires_at: "" }); setEditPCPOpen(true); }}>
                  Schedule Appointment
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Responsible Party — always visible */}
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-4 py-3">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-bold text-blue-900 uppercase tracking-wide">Responsible Party</p>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-blue-700 hover:text-blue-900" onClick={() => { setRpForm({ responsible_party_name: resident.responsible_party_name || "", responsible_party_phone: resident.responsible_party_phone || "", responsible_party_email: resident.responsible_party_email || "", responsible_party_relationship: resident.responsible_party_relationship || "", responsible_party_relationship_other: resident.responsible_party_relationship_other || "" }); setEditRPOpen(true); }}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          </div>
          {(resident.responsible_party_name || resident.responsible_party_phone || resident.responsible_party_email) ? (
            <div className="space-y-1.5">
              <InfoRow icon={User} label="Name" value={resident.responsible_party_name} />
              {resident.responsible_party_relationship && (
                <div className="flex items-start gap-2 text-sm">
                  <User className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <span className="text-muted-foreground text-xs block">Relationship</span>
                    <span className="font-medium text-foreground capitalize">
                      {resident.responsible_party_relationship === "other"
                        ? (resident.responsible_party_relationship_other || "Other")
                        : resident.responsible_party_relationship}
                    </span>
                  </div>
                </div>
              )}
              <InfoRow icon={Phone} label="Phone" value={resident.responsible_party_phone} />
              <InfoRow icon={Mail}  label="Email" value={resident.responsible_party_email} />
            </div>
          ) : (
            <p className="text-xs text-blue-700 italic">No responsible party on file — click Edit to add.</p>
          )}
        </div>
      </CardContent>

      {/* Edit CIN Dialog */}
      <Dialog open={editCINOpen} onOpenChange={setEditCINOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Medi-Cal / CIN #</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">This is the single source of truth for this resident's Medi-Cal CIN number. Updates here reflect on all billing and insurance records.</p>
            <div>
              <Label>Medi-Cal / CIN #</Label>
              <Input className="mt-1 font-mono" placeholder="e.g. 12345678A" value={cinValue} onChange={e => setCINValue(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditCINOpen(false)}>Cancel</Button>
            <Button onClick={handleSaveCIN} disabled={savingCIN}>{savingCIN ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit PCP Dialog */}
      <Dialog open={editPCPOpen} onOpenChange={setEditPCPOpen}>
        <DialogContent className="max-w-sm max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit Primary Care Physician</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>PCP Status</Label>
              <div className="flex flex-col gap-2 mt-2">
                {[
                  { value: "cheema", label: "Cheema PCP" },
                  { value: "existing", label: "Existing PCP" },
                  { value: "override", label: "Bypass (no appointment)" },
                  { value: "unknown", label: "Unknown — to investigate" },
                ].map(opt => (
                  <div key={opt.value} className="flex items-center gap-2">
                    <input type="radio" id={`pcp_edit_${opt.value}`} checked={pcpForm.pcp_status === opt.value}
                      onChange={() => setPcpForm(f => ({ ...f, pcp_status: opt.value }))} className="cursor-pointer" />
                    <Label htmlFor={`pcp_edit_${opt.value}`} className="text-sm cursor-pointer">{opt.label}</Label>
                  </div>
                ))}
              </div>
            </div>
            {pcpForm.pcp_status === "cheema" && (
              <>
                <div>
                  <Label>Appointment Date</Label>
                  <Input type="date" value={pcpForm.cheema_appt_date} onChange={e => setPcpForm(f => ({ ...f, cheema_appt_date: e.target.value }))} className="mt-1" />
                </div>
                <div>
                  <Label>Appointment Time</Label>
                  <Input type="time" value={pcpForm.cheema_appt_time} onChange={e => setPcpForm(f => ({ ...f, cheema_appt_time: e.target.value }))} className="mt-1" />
                </div>
              </>
            )}
            {pcpForm.pcp_status === "existing" && (
              <>
                <div>
                  <Label>PCP Name</Label>
                  <Input placeholder="Dr. Jane Smith" value={pcpForm.current_pcp_name} onChange={e => setPcpForm(f => ({ ...f, current_pcp_name: e.target.value }))} className="mt-1" />
                </div>
                <div>
                  <Label>PCP Phone</Label>
                  <Input placeholder="(916) 555-1234" value={pcpForm.current_pcp_phone} onChange={e => setPcpForm(f => ({ ...f, current_pcp_phone: e.target.value }))} className="mt-1" />
                </div>
                <div>
                  <Label>Appointment Date</Label>
                  <Input type="date" value={pcpForm.pcp_appointment_date} onChange={e => setPcpForm(f => ({ ...f, pcp_appointment_date: e.target.value }))} className="mt-1" />
                </div>
                <div>
                  <Label>Appointment Time</Label>
                  <Input type="time" value={pcpForm.pcp_appointment_time} onChange={e => setPcpForm(f => ({ ...f, pcp_appointment_time: e.target.value }))} className="mt-1" />
                </div>
              </>
            )}
            {pcpForm.pcp_status === "override" && (
              <>
                <div>
                  <Label>Bypass Reason Category <span className="text-destructive">*</span></Label>
                  <select
                    value={pcpForm.pcp_override_reason_category || ""}
                    onChange={e => setPcpForm(f => ({ ...f, pcp_override_reason_category: e.target.value }))}
                    className="mt-1 w-full border rounded-md h-9 px-2 text-sm bg-white"
                  >
                    <option value="">— Select a category —</option>
                    <option value="hospice">Hospice</option>
                    <option value="external_doctor">External doctor</option>
                    <option value="family_declined">Family declined</option>
                    <option value="resident_refused">Resident refused</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <Label>Notes (optional)</Label>
                  <Textarea
                    placeholder="Additional context for the bypass…"
                    value={pcpForm.pcp_override_reason}
                    onChange={e => setPcpForm(f => ({ ...f, pcp_override_reason: e.target.value }))}
                    className="mt-1 min-h-[72px]"
                  />
                </div>
                <div>
                  <Label>Bypass Expires (optional)</Label>
                  <Input
                    type="date"
                    value={pcpForm.pcp_override_expires_at || ""}
                    onChange={e => setPcpForm(f => ({ ...f, pcp_override_expires_at: e.target.value }))}
                    className="mt-1"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Leave blank for permanent. If set, the system auto-resolves and re-evaluates after this date.</p>
                </div>
              </>
            )}
            {pcpForm.pcp_status === "unknown" && (
              <p className="text-xs text-slate-700 bg-slate-50 border border-slate-300 rounded-md p-3">
                PCP status will be marked as unknown. An alert will remain open until a status is recorded.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditPCPOpen(false)}>Cancel</Button>
            <Button onClick={handleSavePCP} disabled={savingPCP}>{savingPCP ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit RP Dialog */}
      <Dialog open={editRPOpen} onOpenChange={setEditRPOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Responsible Party</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Name</Label>
              <Input value={rpForm.responsible_party_name} onChange={e => setRpForm(f => ({ ...f, responsible_party_name: e.target.value }))} className="mt-1" placeholder="Full name" />
            </div>
            <div>
              <Label>Relationship to Resident</Label>
              <Select value={rpForm.responsible_party_relationship} onValueChange={v => setRpForm(f => ({ ...f, responsible_party_relationship: v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select relationship..." /></SelectTrigger>
                <SelectContent>
                  {RP_RELATIONSHIPS.map(r => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {rpForm.responsible_party_relationship === "other" && (
              <div>
                <Label>Describe Relationship</Label>
                <Input value={rpForm.responsible_party_relationship_other} onChange={e => setRpForm(f => ({ ...f, responsible_party_relationship_other: e.target.value }))} className="mt-1" placeholder="e.g. Family friend" />
              </div>
            )}
            <div>
              <Label>Phone</Label>
              <Input value={rpForm.responsible_party_phone} onChange={e => setRpForm(f => ({ ...f, responsible_party_phone: e.target.value }))} className="mt-1" placeholder="(916) 555-1234" />
            </div>
            <div>
              <Label>Email</Label>
              <Input type="email" value={rpForm.responsible_party_email} onChange={e => setRpForm(f => ({ ...f, responsible_party_email: e.target.value }))} className="mt-1" placeholder="rp@example.com" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditRPOpen(false)}>Cancel</Button>
            <Button onClick={handleSaveRP} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}