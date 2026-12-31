import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { base44 } from "@/api/base44Client";
import HealthFlagsSection from "@/components/residents/HealthFlagsSection";
import BillingFlagsSection from "@/components/billing/BillingFlagsSection";
import MasterCareNavigatorCard from "@/components/residents/MasterCareNavigatorCard";
import CaseWorkerCard from "@/components/residents/CaseWorkerCard";
import { emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";
import { calcAge } from "@/lib/residentStatus";
import { format, parseISO } from "date-fns";
import { User, Phone, Mail, Calendar, Building2, Tag, Pencil, CreditCard, AlertTriangle, StickyNote } from "lucide-react";
import { codeStatusLabel } from "@/lib/codeStatus";
import { telHref } from "@/lib/telHref";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQueryClient } from "@tanstack/react-query";
import SignedImage from "@/components/ui/SignedImage";
import ZoomablePhoto from "@/components/residents/ZoomablePhoto";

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

export default function ResidentOverviewCard({ resident, activeFacility, activeRoom, activeBed, activeAssignment, activeBillingProfile, identityEndRef, overseer = false }) {
  const [editRPOpen, setEditRPOpen] = useState(false);
  const [editCINOpen, setEditCINOpen] = useState(false);
  const [cinValue, setCINValue] = useState(resident.medi_cal_cin || "");
  const [savingCIN, setSavingCIN] = useState(false);
  const [rpForm, setRpForm] = useState({
    responsible_party_name: resident.responsible_party_name || "",
    responsible_party_phone: resident.responsible_party_phone || "",
    responsible_party_email: resident.responsible_party_email || "",
    responsible_party_relationship: resident.responsible_party_relationship || "",
    responsible_party_relationship_other: resident.responsible_party_relationship_other || "",
    responsible_party_notes: resident.responsible_party_notes || "",
  });
  // The notes column arrives in its own migration; until it exists on the
  // loaded row the box stays hidden and the save leaves it out.
  const hasRpNotes = Object.prototype.hasOwnProperty.call(resident, "responsible_party_notes");
  const [saving, setSaving] = useState(false);
  const [rpEmailError, setRpEmailError] = useState(null);
  const qc = useQueryClient();

  const handleSaveCIN = async () => {
    // Administrator Overseer: the Medi-Cal / CIN number is view only.
    if (overseer) return;
    setSavingCIN(true);
    await base44.entities.Resident.update(resident.id, { medi_cal_cin: cinValue.trim() || null });
    qc.invalidateQueries({ queryKey: ["residents"] });
    setSavingCIN(false);
    setEditCINOpen(false);
  };

  const handleSaveRP = async () => {
    // Email format is checked ON SAVE ONLY. Some existing records carry notes
    // rather than an address in this column; nothing here rewrites stored data.
    const emailProblem = emailError(rpForm.responsible_party_email);
    if (emailProblem) {
      setRpEmailError(emailProblem);
      return;
    }
    setRpEmailError(null);
    setSaving(true);
    await base44.entities.Resident.update(resident.id, {
      responsible_party_name: rpForm.responsible_party_name,
      responsible_party_phone: rpForm.responsible_party_phone,
      responsible_party_email: rpForm.responsible_party_email,
      responsible_party_relationship: rpForm.responsible_party_relationship || null,
      responsible_party_relationship_other: rpForm.responsible_party_relationship_other || null,
      ...(hasRpNotes ? { responsible_party_notes: rpForm.responsible_party_notes.trim() || null } : {}),
    });
    qc.invalidateQueries({ queryKey: ["residents"] });
    setSaving(false);
    setEditRPOpen(false);
  };

  const age = calcAge(resident.date_of_birth);
  const fullName = [resident.first_name, resident.middle_name, resident.last_name].filter(Boolean).join(" ");
  const placementStr = activeFacility
    ? `${activeFacility.name}${activeRoom ? ` · Room ${activeRoom.room_number}` : ""}${activeBed ? ` · Bed ${activeBed.bed_label}` : ""}`
    : null;
  // Facility phone (public.facility.phone, free text). Trimmed so a
  // whitespace-only value is treated as "no phone on file".
  const facilityTel = telHref(activeFacility?.phone);
  const facilityPhone = facilityTel ? String(activeFacility.phone).trim() : null;
  


  return (
    <Card className="overflow-hidden">
      {/* Top banner */}
      <div className="bg-gradient-to-r from-primary/10 to-primary/5 px-6 pt-6 pb-4 max-md:px-4 max-md:pt-4">
        <div className="flex items-start gap-4">
          {/* Photo or avatar */}
          <div className="shrink-0">
            {resident.profile_image_url ? (
              <ZoomablePhoto src={resident.profile_image_url} alt={fullName}><SignedImage src={resident.profile_image_url} alt={fullName} className="w-16 h-16 rounded-full object-cover border-2 border-white shadow" /></ZoomablePhoto>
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
                <div className="text-right shrink-0 max-md:text-left max-md:shrink max-md:min-w-0 max-md:w-full">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide font-semibold mb-0.5">Facility Address</p>
                  <p className="text-sm text-foreground font-medium break-words">{activeFacility.address}</p>
                  {/* Facility phone — secondary line under the address, tappable
                      on mobile via tel:. Rendered ONLY when public.facility.phone
                      holds a dialable value; NULL / "" / whitespace (common for
                      outside/partner homes) renders nothing — no label, no dash. */}
                  {facilityPhone && (
                    <a
                      href={facilityTel}
                      className="block text-xs text-muted-foreground hover:text-foreground hover:underline underline-offset-2 mt-0.5"
                    >
                      {facilityPhone}
                    </a>
                  )}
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
                {!overseer && (
                  <button onClick={() => { setCINValue(resident.medi_cal_cin || ""); setEditCINOpen(true); }} className="ml-1 text-muted-foreground hover:text-foreground transition">
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
            {!resident.medi_cal_cin && overseer && (
              <p className="text-xs text-muted-foreground mt-1">No Medi-Cal / CIN # on file</p>
            )}
            {!resident.medi_cal_cin && !overseer && (
              <button onClick={() => { setCINValue(""); setEditCINOpen(true); }} className="text-xs text-muted-foreground hover:text-foreground mt-1 flex items-center gap-1 underline underline-offset-2">
                <CreditCard className="w-3 h-3" />Add Medi-Cal / CIN #
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Sticky-header trigger. Zero-height, no styling, no visual effect — it
          exists only so the condensed sticky bar can key off the IDENTITY ROW
          above (avatar, name, age, status pill, payer) rather than the whole
          card. Observing the card meant a resident with a long Health Summary
          kept the bar hidden until the user had scrolled almost to the bottom;
          this sentinel leaves the viewport the moment the name does, so the
          trigger point no longer depends on how tall the card below it is.
          Observed by useScrolledPast in ResidentDetail. */}
      <div ref={identityEndRef} className="h-0" aria-hidden="true" />

      <CardContent className="pt-4 pb-5 space-y-5">
        {/* Key info grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
          <InfoRow icon={Building2} label="Current Placement" value={placementStr} />
          <InfoRow icon={Calendar} label="Move-In Date" value={resident.move_in_date ? format(parseISO(resident.move_in_date), "MMM d, yyyy") : null} />
          <InfoRow icon={Tag} label="LLC ID" value={resident.llc_id || null} />
          <InfoRow icon={Calendar} label="Date of Birth" value={resident.date_of_birth ? format(parseISO(resident.date_of_birth), "MMM d, yyyy") : null} />
          {activeAssignment?.start_date && (
            <InfoRow icon={Calendar} label="At This Home Since" value={format(parseISO(activeAssignment.start_date), "MMM d, yyyy")} />
          )}
          {resident.primary_diagnosis && (
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground mb-0.5">Primary Diagnosis</p>
              <p className="text-sm font-medium">{resident.primary_diagnosis}</p>
            </div>
          )}
          {/* Allergies — safety-critical, so it gets warning emphasis matching
              the amber HEALTH FLAGS pill convention. Rendered only when
              populated; an empty column is NOT the same as "no known
              allergies", so we never print a reassuring value here. */}
          {resident.allergies && (
            <div className="sm:col-span-2">
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2">
                <p className="text-xs font-bold text-amber-800 uppercase tracking-wide flex items-center gap-1.5 mb-0.5">
                  <AlertTriangle className="w-3.5 h-3.5" />Allergies
                </p>
                <p className="text-sm font-semibold text-amber-900 whitespace-pre-wrap">{resident.allergies}</p>
              </div>
            </div>
          )}
          {codeStatusLabel(resident.code_status) && (
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Code Status</p>
              <p className="text-sm font-medium">{codeStatusLabel(resident.code_status)}</p>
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
          <HealthFlagsSection residentId={resident.id} foodTexture={resident.food_texture} />
        </div>

        {/* Billing Flags — read-only echo of the Billing tab's chips. Both
            sections keep their labels so the two flag families stay tellable
            apart at a glance. */}
        <div>
          <BillingFlagsSection residentId={resident.id} variant="compact" />
        </div>

        {/* Responsible Party — always visible */}
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-4 py-3">
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-bold text-blue-900 uppercase tracking-wide">Personal Contact / Responsible Party</p>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-blue-700 hover:text-blue-900" onClick={() => { setRpForm({ responsible_party_name: resident.responsible_party_name || "", responsible_party_phone: resident.responsible_party_phone || "", responsible_party_email: resident.responsible_party_email || "", responsible_party_relationship: resident.responsible_party_relationship || "", responsible_party_relationship_other: resident.responsible_party_relationship_other || "", responsible_party_notes: resident.responsible_party_notes || "" }); setEditRPOpen(true); }}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          </div>
          {(resident.responsible_party_name || resident.responsible_party_phone || resident.responsible_party_email || resident.responsible_party_notes) ? (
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
              {resident.responsible_party_notes && (
                <div className="flex items-start gap-2 text-sm">
                  <StickyNote className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <span className="text-muted-foreground text-xs block">Notes</span>
                    <span className="text-foreground whitespace-pre-wrap break-words">{resident.responsible_party_notes}</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-blue-700 italic">No responsible party on file — click Edit to add.</p>
          )}
        </div>

        {/* MasterCare Care Navigator — renders nothing unless the resident has
            an active MasterCare billing profile. */}
        <MasterCareNavigatorCard residentId={resident.id} />

        {/* Case Worker — shown for every resident, regardless of payer. */}
        <CaseWorkerCard residentId={resident.id} />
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

      {/* Edit RP Dialog */}
      <Dialog open={editRPOpen} onOpenChange={setEditRPOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Personal Contact / Responsible Party</DialogTitle></DialogHeader>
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
              <Input
                type="email"
                value={rpForm.responsible_party_email}
                onChange={e => { setRpForm(f => ({ ...f, responsible_party_email: e.target.value })); setRpEmailError(null); }}
                className={`mt-1 ${rpEmailError ? "border-red-500 focus-visible:ring-red-500" : ""}`}
                placeholder="rp@example.com"
                aria-invalid={!!rpEmailError}
              />
              {rpEmailError && <p className="text-xs text-red-600 mt-1">{EMAIL_ERROR_MESSAGE}</p>}
            </div>
            {hasRpNotes && (
              <div>
                <Label>Notes</Label>
                <Textarea
                  value={rpForm.responsible_party_notes}
                  onChange={e => setRpForm(f => ({ ...f, responsible_party_notes: e.target.value }))}
                  className="mt-1"
                  rows={3}
                  maxLength={2000}
                  placeholder="e.g. Best time to call, who to ask for"
                />
              </div>
            )}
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