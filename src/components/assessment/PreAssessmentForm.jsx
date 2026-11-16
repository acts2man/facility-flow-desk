import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { SourceReadOnly, PayerReadOnly, OutsideCompanyReadOnly } from "@/components/assessment/LeadFactsReadOnly";
import { PRE_ASSESSMENT_PARKED_KEYS, omitKeys, leadPayerIsPrivatePay, formIsDirty, mayLeaveForLeadCard } from "@/lib/assessmentLeadFacts";

const SECTIONS = ["Referral", "Current Location", "Medical", "Flags", "Financial", "Preferences", "Responsible Party", "Notes"];

const FLAGS = [
  "wound_care","bedridden","dementia","alzheimers","aggressive","medication_mgmt",
  "oxygen","catheter","hospice","dialysis","two_person_transfer","fall_risk",
  "wandering","sundowning","insulin_dependent","tube_feeding",
];

const FLAG_LABELS = {
  wound_care: "Wound Care", bedridden: "Bedridden", dementia: "Dementia",
  alzheimers: "Alzheimer's", aggressive: "Aggressive", medication_mgmt: "Medication Mgmt",
  oxygen: "Oxygen", catheter: "Catheter", hospice: "Hospice", dialysis: "Dialysis",
  two_person_transfer: "2-Person Transfer", fall_risk: "Fall Risk",
  wandering: "Wandering", sundowning: "Sundowning", insulin_dependent: "Insulin Dependent",
  tube_feeding: "Tube Feeding",
};

const emptyForm = {
  referral_contact_name: "", referral_contact_phone: "", referral_contact_email: "", referral_date: "",
  current_location_type: "", current_location_name: "",
  primary_diagnosis: "", secondary_diagnoses: "", current_medications: "", allergies: "",
  attending_physician_name: "", attending_physician_phone: "",
  flag_wound_care: false, flag_bedridden: false, flag_dementia: false, flag_alzheimers: false,
  flag_aggressive: false, flag_medication_mgmt: false, flag_oxygen: false, flag_catheter: false,
  flag_hospice: false, flag_dialysis: false, flag_two_person_transfer: false, flag_fall_risk: false,
  flag_wandering: false, flag_sundowning: false, flag_insulin_dependent: false, flag_tube_feeding: false,
  insurance_number: "", cin_number: "", monthly_budget: "",
  // referral_source, payer_type and placement_fee_expected are deliberately NOT here:
  // see PRE_ASSESSMENT_PARKED_KEYS (the lead card owns them).
  gender_preference: "", preferred_area: "", preferred_move_in_date: "", private_room_required: false,
  dietary_needs: "", language_spoken: "", cultural_preferences: "",
  rp_name: "", rp_relationship: "", rp_phone_primary: "", rp_phone_secondary: "", rp_email: "",
  rp_address: "", rp_is_decision_maker: false, rp_poa_on_file: false,
  summary_notes: "", internal_agent_notes: "",
};

export default function PreAssessmentForm({ open, onOpenChange, leadId, existing, onSaved }) {
  const [section, setSection] = useState(0);
  const [form, setForm] = useState(emptyForm);
  // What the form held when it was last loaded; differs from `form` = unsaved changes.
  const [baseline, setBaseline] = useState(emptyForm);
  const qc = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    const initial = existing ? { ...emptyForm, ...existing } : emptyForm;
    setForm(initial);
    setBaseline(initial);
    setSection(0);
  }, [existing, open]);

  // The lead card owns source, payer and the outside-company fee; this form only
  // reads them. Same query keys as the lead page, so they come from its cache.
  const { data: lead } = useQuery({
    queryKey: ["lead", leadId],
    queryFn: () => base44.entities.Lead.filter({ id: leadId }).then(r => r[0]),
    enabled: open && !!leadId,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: open,
  });
  // "Change on lead card": ask first when something was typed; false = stay.
  const leaveForLeadCard = () => {
    if (!mayLeaveForLeadCard(formIsDirty(form, baseline), (msg) => window.confirm(msg))) return false;
    onOpenChange(false);
    return true;
  };

  // Monthly budget is a private-pay detail. Show it when the lead's payer is
  // private pay, or when this record already has a payer type of PrivatePay or a
  // saved budget (so a saved budget is never hidden or lost).
  const showBudget = leadPayerIsPrivatePay(lead, payerAliases)
    || form.payer_type === "PrivatePay"
    || (form.monthly_budget !== "" && form.monthly_budget != null);

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));

  const mutation = useMutation({
    mutationFn: (data) => {
      // The parked columns are never sent, so saved values are left exactly as
      // they are (not blanked, not rewritten).
      const payload = omitKeys(data, PRE_ASSESSMENT_PARKED_KEYS);
      if (payload.monthly_budget === "") payload.monthly_budget = null;
      return existing
        ? base44.entities.PreAssessment.update(existing.id, payload)
        : base44.entities.PreAssessment.create({ ...payload, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pre-assessment", leadId] });
      toast({ title: "Pre-Assessment saved" });
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Pre-Assessment Form</DialogTitle>
          <div className="flex gap-1 flex-wrap mt-2">
            {SECTIONS.map((s, i) => (
              <button key={s} onClick={() => setSection(i)}
                className={`text-xs px-2 py-1 rounded-full border transition-colors ${i === section ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary"}`}>
                {s}
              </button>
            ))}
          </div>
        </DialogHeader>

        <div className="overflow-y-auto flex-1 pr-1 space-y-4">
          {section === 0 && (
            <>
              <Row2>
                <Field label="Referral Source">
                  <SourceReadOnly lead={lead} leadId={leadId} onNavigate={leaveForLeadCard} />
                </Field>
                <Field label="Referral Date"><Input type="date" value={form.referral_date} onChange={f("referral_date")} /></Field>
              </Row2>
              <Row2>
                <Field label="Contact Name"><Input value={form.referral_contact_name} onChange={f("referral_contact_name")} /></Field>
                <Field label="Contact Phone"><Input value={form.referral_contact_phone} onChange={f("referral_contact_phone")} /></Field>
              </Row2>
              <Field label="Contact Email"><Input value={form.referral_contact_email} onChange={f("referral_contact_email")} /></Field>
            </>
          )}

          {section === 1 && (
            <>
              <Row2>
                <Field label="Current Location Type">
                  <Select value={form.current_location_type} onValueChange={fs("current_location_type")}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>
                      {["Hospital","SNF","Home","Other facility"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Location Name"><Input value={form.current_location_name} onChange={f("current_location_name")} /></Field>
              </Row2>
            </>
          )}

          {section === 2 && (
            <>
              <Field label="Primary Diagnosis"><Input value={form.primary_diagnosis} onChange={f("primary_diagnosis")} /></Field>
              <Field label="Secondary Diagnoses"><Textarea value={form.secondary_diagnoses} onChange={f("secondary_diagnoses")} rows={2} /></Field>
              <Field label="Current Medications"><Textarea value={form.current_medications} onChange={f("current_medications")} rows={3} /></Field>
              <Field label="Allergies"><Input value={form.allergies} onChange={f("allergies")} /></Field>
              <Row2>
                <Field label="Attending Physician"><Input value={form.attending_physician_name} onChange={f("attending_physician_name")} /></Field>
                <Field label="Physician Phone"><Input value={form.attending_physician_phone} onChange={f("attending_physician_phone")} /></Field>
              </Row2>
            </>
          )}

          {section === 3 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {FLAGS.map(flag => (
                <div key={flag} className="flex items-center gap-2">
                  <Checkbox id={flag} checked={!!form[`flag_${flag}`]} onCheckedChange={fb(`flag_${flag}`)} />
                  <label htmlFor={flag} className="text-sm cursor-pointer">{FLAG_LABELS[flag]}</label>
                </div>
              ))}
            </div>
          )}

          {section === 4 && (
            <>
              <Row2>
                <Field label="Primary Payer">
                  <PayerReadOnly lead={lead} payerAliases={payerAliases} leadId={leadId} onNavigate={leaveForLeadCard} />
                </Field>
                {showBudget && (
                  <Field label="Monthly Budget ($)"><Input type="number" value={form.monthly_budget} onChange={f("monthly_budget")} /></Field>
                )}
              </Row2>
              <Row2>
                <Field label="Insurance Number"><Input value={form.insurance_number} onChange={f("insurance_number")} /></Field>
                <Field label="CIN Number"><Input value={form.cin_number} onChange={f("cin_number")} /></Field>
              </Row2>
              {lead?.using_agent && (
                <div className="space-y-0.5">
                  <OutsideCompanyReadOnly lead={lead} />
                </div>
              )}
            </>
          )}

          {section === 5 && (
            <>
              <Row2>
                <Field label="Gender Preference">
                  <Select value={form.gender_preference} onValueChange={fs("gender_preference")}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>
                      {["Male only","Female only","No preference"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Preferred Move-In Date"><Input type="date" value={form.preferred_move_in_date} onChange={f("preferred_move_in_date")} /></Field>
              </Row2>
              <Field label="Preferred Area"><Input value={form.preferred_area} onChange={f("preferred_area")} /></Field>
              <Row2>
                <Field label="Language Spoken"><Input value={form.language_spoken} onChange={f("language_spoken")} /></Field>
                <Field label="Dietary Needs"><Input value={form.dietary_needs} onChange={f("dietary_needs")} /></Field>
              </Row2>
              <Field label="Cultural Preferences"><Input value={form.cultural_preferences} onChange={f("cultural_preferences")} /></Field>
              <div className="flex items-center gap-2">
                <Checkbox id="private_room" checked={!!form.private_room_required} onCheckedChange={fb("private_room_required")} />
                <label htmlFor="private_room" className="text-sm cursor-pointer">Private room required</label>
              </div>
            </>
          )}

          {section === 6 && (
            <>
              <Row2>
                <Field label="RP Name"><Input value={form.rp_name} onChange={f("rp_name")} /></Field>
                <Field label="Relationship"><Input value={form.rp_relationship} onChange={f("rp_relationship")} /></Field>
              </Row2>
              <Row2>
                <Field label="Primary Phone"><Input value={form.rp_phone_primary} onChange={f("rp_phone_primary")} /></Field>
                <Field label="Secondary Phone"><Input value={form.rp_phone_secondary} onChange={f("rp_phone_secondary")} /></Field>
              </Row2>
              <Row2>
                <Field label="Email"><Input value={form.rp_email} onChange={f("rp_email")} /></Field>
                <Field label="Address"><Input value={form.rp_address} onChange={f("rp_address")} /></Field>
              </Row2>
              <div className="flex gap-6">
                <div className="flex items-center gap-2">
                  <Checkbox id="decision_maker" checked={!!form.rp_is_decision_maker} onCheckedChange={fb("rp_is_decision_maker")} />
                  <label htmlFor="decision_maker" className="text-sm cursor-pointer">Decision maker</label>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="poa_on_file" checked={!!form.rp_poa_on_file} onCheckedChange={fb("rp_poa_on_file")} />
                  <label htmlFor="poa_on_file" className="text-sm cursor-pointer">POA on file</label>
                </div>
              </div>
            </>
          )}

          {section === 7 && (
            <>
              <Field label="Summary Notes"><Textarea value={form.summary_notes} onChange={f("summary_notes")} rows={4} /></Field>
              <Field label="Internal Agent Notes"><Textarea value={form.internal_agent_notes} onChange={f("internal_agent_notes")} rows={4} /></Field>
            </>
          )}
        </div>

        <DialogFooter className="pt-2 border-t border-border">
          <div className="flex items-center justify-between w-full">
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setSection(s => Math.max(0, s - 1))} disabled={section === 0}>← Prev</Button>
              <Button variant="outline" size="sm" onClick={() => setSection(s => Math.min(SECTIONS.length - 1, s + 1))} disabled={section === SECTIONS.length - 1}>Next →</Button>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending || section < SECTIONS.length - 1}>
                {mutation.isPending ? "Saving..." : "Save & Complete"}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }) {
  return <div className="space-y-1"><Label className="text-xs">{label}</Label>{children}</div>;
}
function Row2({ children }) {
  return <div className="grid grid-cols-2 gap-3">{children}</div>;
}