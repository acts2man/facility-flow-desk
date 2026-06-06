import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";

const SECTIONS = ["Visit Info", "Mobility", "Cognitive", "ADLs", "Medical", "Nutrition", "Psychosocial", "Financial", "Recommendation"];

const ADL_OPTIONS = ["Independent", "Needs assistance", "Fully dependent"];
const IMPAIR_OPTIONS = ["Intact", "Mildly impaired", "Severely impaired"];

const emptyForm = {
  assessment_date: "", assessment_location: "", assessor_name: "",
  ambulatory_status: "", transfer_ability: "", fall_history: false, fall_count: "", fall_circumstances: "", grip_strength: "",
  skin_integrity: "", wound_location: "", wound_stage: "", wound_treatment: "",
  cognitive_status: "", cognition_diagnosis: "", short_term_memory: "", long_term_memory: "",
  orientation_person: "", orientation_place: "", orientation_time: "", communication_ability: "",
  adl_bathing: "", adl_dressing: "", adl_grooming: "", adl_toileting: "", adl_continence: "",
  adl_continence_type: "", adl_eating: "", adl_meal_prep: "", adl_medication_mgmt: "",
  current_diagnoses: "", medications_list: "", medical_allergies: "", physician_name: "", physician_phone: "",
  hospice_enrolled: false, hospice_agency: "", dialysis: false, dialysis_schedule: "", recent_hospitalizations: "",
  oxygen_flow_rate: "", wound_details: "",
  diet_type: "", fluid_consistency: "", feeding_assistance: false, weight_lbs: "", height: "",
  weight_loss: false, weight_loss_details: "", food_allergies: "", dietary_preferences: "",
  social_history: "", preferred_activities: "", primary_language: "", interpreter_needed: false,
  emotional_status: "", mental_health_history: false, mental_health_diagnosis: "", elopement_risk: "",
  suicide_risk: "", smoking: false, environmental_preference: "",
  payer_type_confirmed: "", insurance_id: "", auth_number: "", auth_start_date: "", auth_end_date: "",
  case_manager_name: "", case_manager_phone: "", placement_rate_agreed: "",
  recommendation: "", conditions_required: "", not_recommended_reason: "", assessment_notes: "",
};

export default function InPersonAssessmentForm({ open, onOpenChange, leadId, existing, onSaved }) {
  const [section, setSection] = useState(0);
  const [form, setForm] = useState(emptyForm);
  const qc = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    if (existing) setForm({ ...emptyForm, ...existing });
    else setForm(emptyForm);
    setSection(0);
  }, [existing, open]);

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));

  const mutation = useMutation({
    mutationFn: (data) => {
      const payload = { ...data };
      return existing
        ? base44.entities.InPersonAssessment.update(existing.id, payload)
        : base44.entities.InPersonAssessment.create({ ...payload, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inperson-assessment", leadId] });
      toast({ title: "In-Person Assessment saved" });
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const SelectField = ({ label, field, options }) => (
    <Field label={label}>
      <Select value={form[field]} onValueChange={fs(field)}>
        <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
        <SelectContent>{options.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>In-Person Assessment</DialogTitle>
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
                <Field label="Assessment Date"><Input type="date" value={form.assessment_date} onChange={f("assessment_date")} /></Field>
                <Field label="Location"><Input value={form.assessment_location} onChange={f("assessment_location")} /></Field>
              </Row2>
              <Field label="Assessor Name"><Input value={form.assessor_name} onChange={f("assessor_name")} /></Field>
            </>
          )}

          {section === 1 && (
            <>
              <SelectField label="Ambulatory Status" field="ambulatory_status" options={["Independent","With assistance","Non-ambulatory","Bedridden"]} />
              <SelectField label="Transfer Ability" field="transfer_ability" options={["Independent","1-person assist","2-person assist","Hoyer lift required"]} />
              <SelectField label="Grip Strength" field="grip_strength" options={["Normal","Reduced","Significantly impaired"]} />
              <SelectField label="Skin Integrity" field="skin_integrity" options={["Intact","Minor breakdown","Active wounds"]} />
              {form.skin_integrity === "Active wounds" && (
                <Row2>
                  <Field label="Wound Location"><Input value={form.wound_location} onChange={f("wound_location")} /></Field>
                  <Field label="Wound Stage"><Input value={form.wound_stage} onChange={f("wound_stage")} /></Field>
                </Row2>
              )}
              <div className="flex items-center gap-2">
                <Checkbox id="fall_history" checked={!!form.fall_history} onCheckedChange={fb("fall_history")} />
                <label htmlFor="fall_history" className="text-sm">Fall history</label>
              </div>
              {form.fall_history && (
                <Row2>
                  <Field label="Fall Count"><Input type="number" value={form.fall_count} onChange={f("fall_count")} /></Field>
                  <Field label="Circumstances"><Input value={form.fall_circumstances} onChange={f("fall_circumstances")} /></Field>
                </Row2>
              )}
            </>
          )}

          {section === 2 && (
            <>
              <SelectField label="Cognitive Status" field="cognitive_status" options={["Independent","Mild impairment","Moderate impairment","Severe impairment"]} />
              <SelectField label="Cognition Diagnosis" field="cognition_diagnosis" options={["Dementia","Alzheimer's","Traumatic Brain Injury","Other","None"]} />
              <SelectField label="Short-Term Memory" field="short_term_memory" options={IMPAIR_OPTIONS} />
              <SelectField label="Long-Term Memory" field="long_term_memory" options={IMPAIR_OPTIONS} />
              <Row2>
                <SelectField label="Oriented to Person" field="orientation_person" options={["Oriented","Disoriented"]} />
                <SelectField label="Oriented to Place" field="orientation_place" options={["Oriented","Disoriented"]} />
              </Row2>
              <SelectField label="Oriented to Time" field="orientation_time" options={["Oriented","Disoriented"]} />
              <SelectField label="Communication Ability" field="communication_ability" options={["Verbal","Limited verbal","Non-verbal"]} />
              <SelectField label="Elopement Risk" field="elopement_risk" options={["Low","Medium","High"]} />
            </>
          )}

          {section === 3 && (
            <>
              <Row2>
                <SelectField label="Bathing" field="adl_bathing" options={ADL_OPTIONS} />
                <SelectField label="Dressing" field="adl_dressing" options={ADL_OPTIONS} />
              </Row2>
              <Row2>
                <SelectField label="Grooming" field="adl_grooming" options={ADL_OPTIONS} />
                <SelectField label="Toileting" field="adl_toileting" options={ADL_OPTIONS} />
              </Row2>
              <Row2>
                <SelectField label="Eating" field="adl_eating" options={ADL_OPTIONS} />
                <SelectField label="Meal Prep" field="adl_meal_prep" options={ADL_OPTIONS} />
              </Row2>
              <Row2>
                <SelectField label="Continence" field="adl_continence" options={["Continent","Occasionally incontinent","Incontinent"]} />
                <SelectField label="Medication Mgmt" field="adl_medication_mgmt" options={ADL_OPTIONS} />
              </Row2>
            </>
          )}

          {section === 4 && (
            <>
              <Field label="Current Diagnoses"><Textarea value={form.current_diagnoses} onChange={f("current_diagnoses")} rows={3} /></Field>
              <Field label="Medications List"><Textarea value={form.medications_list} onChange={f("medications_list")} rows={3} /></Field>
              <Field label="Allergies"><Input value={form.medical_allergies} onChange={f("medical_allergies")} /></Field>
              <Row2>
                <Field label="Physician Name"><Input value={form.physician_name} onChange={f("physician_name")} /></Field>
                <Field label="Physician Phone"><Input value={form.physician_phone} onChange={f("physician_phone")} /></Field>
              </Row2>
              <div className="flex items-center gap-2">
                <Checkbox id="hospice" checked={!!form.hospice_enrolled} onCheckedChange={fb("hospice_enrolled")} />
                <label htmlFor="hospice" className="text-sm">Hospice enrolled</label>
              </div>
              {form.hospice_enrolled && <Field label="Hospice Agency"><Input value={form.hospice_agency} onChange={f("hospice_agency")} /></Field>}
              <div className="flex items-center gap-2">
                <Checkbox id="dialysis" checked={!!form.dialysis} onCheckedChange={fb("dialysis")} />
                <label htmlFor="dialysis" className="text-sm">Dialysis</label>
              </div>
              {form.dialysis && <Field label="Dialysis Schedule"><Input value={form.dialysis_schedule} onChange={f("dialysis_schedule")} /></Field>}
              <Field label="Recent Hospitalizations"><Textarea value={form.recent_hospitalizations} onChange={f("recent_hospitalizations")} rows={2} /></Field>
            </>
          )}

          {section === 5 && (
            <>
              <SelectField label="Diet Type" field="diet_type" options={["Regular","Mechanical soft","Pureed","Liquid","Diabetic","Other"]} />
              <SelectField label="Fluid Consistency" field="fluid_consistency" options={["Thin","Nectar thick","Honey thick","Pudding thick"]} />
              <Row2>
                <Field label="Weight (lbs)"><Input type="number" value={form.weight_lbs} onChange={f("weight_lbs")} /></Field>
                <Field label="Height"><Input value={form.height} onChange={f("height")} placeholder="e.g. 5'6&quot;" /></Field>
              </Row2>
              <div className="flex items-center gap-2">
                <Checkbox id="weight_loss" checked={!!form.weight_loss} onCheckedChange={fb("weight_loss")} />
                <label htmlFor="weight_loss" className="text-sm">Recent weight loss</label>
              </div>
              {form.weight_loss && <Field label="Weight Loss Details"><Input value={form.weight_loss_details} onChange={f("weight_loss_details")} /></Field>}
              <Field label="Food Allergies"><Input value={form.food_allergies} onChange={f("food_allergies")} /></Field>
              <Field label="Dietary Preferences"><Input value={form.dietary_preferences} onChange={f("dietary_preferences")} /></Field>
            </>
          )}

          {section === 6 && (
            <>
              <SelectField label="Emotional Status" field="emotional_status" options={["Calm","Anxious","Depressed","Agitated","Appropriate"]} />
              <Field label="Social History"><Textarea value={form.social_history} onChange={f("social_history")} rows={3} /></Field>
              <Field label="Preferred Activities"><Input value={form.preferred_activities} onChange={f("preferred_activities")} /></Field>
              <Row2>
                <Field label="Primary Language"><Input value={form.primary_language} onChange={f("primary_language")} /></Field>
                <div className="flex items-center gap-2 mt-5">
                  <Checkbox id="interpreter" checked={!!form.interpreter_needed} onCheckedChange={fb("interpreter_needed")} />
                  <label htmlFor="interpreter" className="text-sm">Interpreter needed</label>
                </div>
              </Row2>
              <div className="flex items-center gap-2">
                <Checkbox id="mh_history" checked={!!form.mental_health_history} onCheckedChange={fb("mental_health_history")} />
                <label htmlFor="mh_history" className="text-sm">Mental health history</label>
              </div>
              {form.mental_health_history && <Field label="MH Diagnosis"><Input value={form.mental_health_diagnosis} onChange={f("mental_health_diagnosis")} /></Field>}
              <SelectField label="Suicide Risk Screening" field="suicide_risk" options={["Screened negative","Screened positive"]} />
              <SelectField label="Environmental Preference" field="environmental_preference" options={["Private room","Shared room","No preference"]} />
            </>
          )}

          {section === 7 && (
            <>
              <SelectField label="Payer Type Confirmed" field="payer_type_confirmed" options={["MasterCare_NFT","MasterCare_Recup","MediCal","Kaiser","CalAIM","CalPERS","ILS","SSI","SSA","PrivatePay","Other"]} />
              <Row2>
                <Field label="Insurance ID"><Input value={form.insurance_id} onChange={f("insurance_id")} /></Field>
                <Field label="Auth Number"><Input value={form.auth_number} onChange={f("auth_number")} /></Field>
              </Row2>
              <Row2>
                <Field label="Auth Start"><Input type="date" value={form.auth_start_date} onChange={f("auth_start_date")} /></Field>
                <Field label="Auth End"><Input type="date" value={form.auth_end_date} onChange={f("auth_end_date")} /></Field>
              </Row2>
              <Row2>
                <Field label="Case Manager"><Input value={form.case_manager_name} onChange={f("case_manager_name")} /></Field>
                <Field label="Case Manager Phone"><Input value={form.case_manager_phone} onChange={f("case_manager_phone")} /></Field>
              </Row2>
              <Field label="Agreed Placement Rate ($)"><Input type="number" value={form.placement_rate_agreed} onChange={f("placement_rate_agreed")} /></Field>
            </>
          )}

          {section === 8 && (
            <>
              <SelectField label="Recommendation" field="recommendation" options={["Yes","No","Conditional"]} />
              {form.recommendation === "Conditional" && (
                <Field label="Conditions Required"><Textarea value={form.conditions_required} onChange={f("conditions_required")} rows={2} /></Field>
              )}
              {form.recommendation === "No" && (
                <SelectField label="Reason Not Recommended" field="not_recommended_reason" options={["Medical complexity too high","Behavioral risk","Payer issue","Facility mismatch","Other"]} />
              )}
              <Field label="Assessment Notes"><Textarea value={form.assessment_notes} onChange={f("assessment_notes")} rows={4} /></Field>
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