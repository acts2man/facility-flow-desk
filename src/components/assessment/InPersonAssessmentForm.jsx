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
import { AlertTriangle, Brain, ExternalLink } from "lucide-react";
import { useActor } from "@/hooks/useActor";

// Tabs follow the placement intake document flow.
const SECTIONS = [
  "Demographics", "Background", "Mobility & ADLs", "Cognition", "Medical & PCP",
  "Psychiatric", "Conditions", "Substance & Legal", "About Me", "Independence",
  "Care & Transition", "Sign-off",
];

const ADL_OPTIONS = ["Independent", "Needs assistance", "Fully dependent"];
const IMPAIR_OPTIONS = ["Intact", "Mildly impaired", "Severely impaired"];
const RISK_OPTIONS = ["Low", "Medium", "High"];
const WOUND_STAGES = ["Stage 1", "Stage 2", "Stage 3", "Stage 4", "Unstageable", "Deep tissue injury"];

// Completed-years age from a date string (date column 'YYYY-MM-DD' or ISO).
function computeAge(dob) {
  if (!dob) return null;
  const raw = String(dob);
  const d = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
  if (isNaN(d)) return null;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age -= 1;
  return age;
}

// Open-ended/optional field with an "N/A" toggle. Module scope so its identity is
// stable across renders (an inline component would remount the input each
// keystroke and steal focus). When N/A is on, the input is disabled and the
// stored value is the literal "N/A".
function NAField({ label, value, onChange, naActive, onToggleNA, multiline, rows, type, placeholder }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <Checkbox className="h-4 w-4" checked={naActive} onCheckedChange={onToggleNA} />N/A
        </label>
      </div>
      {naActive ? (
        <Input disabled value="N/A" className="h-11 text-base" />
      ) : multiline ? (
        <Textarea value={value} onChange={onChange} rows={rows || 3} placeholder={placeholder} className="text-base" />
      ) : (
        <Input type={type} value={value} onChange={onChange} placeholder={placeholder} className="h-11 text-base" />
      )}
    </div>
  );
}

function Field({ label, children }) {
  return <div className="space-y-1"><Label className="text-xs">{label}</Label>{children}</div>;
}
function SubHead({ children }) {
  return <h4 className="text-sm font-semibold text-foreground pt-1">{children}</h4>;
}

// Every column the form binds — existing in_person_assessment columns plus the
// new intake gap columns. Known-existing boolean columns default to false; new
// yes/no fields are STRING selects ("Yes"/"No") which Postgres coerces safely
// whether the column is text or boolean. fall_history is a Yes/No string here
// but written back as a real boolean (its column is boolean).
const emptyForm = {
  // Demographics & contacts
  height: "", weight_lbs: "", ssn: "", responsible_hospital: "", aps_involvement: "",
  dnr_status: "", dnr_form_on_file: "", religious_preference: "", primary_language: "",
  interpreter_needed: false, payee_name: "", payee_phone: "", payee_email: "",
  // Background
  hospital_treatment_for: "", hospitalizations_6mo: "", recent_hospitalizations: "",
  previous_living_situation: "", prior_contact_person: "", cannot_return_reason: "",
  // Mobility, transfer & ADLs
  ambulatory_status: "", transfer_ability: "", fall_history: "", fall_count: "", fall_circumstances: "",
  fall_risk: "", grip_strength: "", skin_integrity: "",
  adl_bathing: "", adl_dressing: "", adl_grooming: "", adl_toileting: "", adl_eating: "",
  adl_meal_prep: "", adl_medication_mgmt: "", adl_continence: "", adl_continence_type: "",
  // Cognition
  cognitive_status: "", cognition_diagnosis: "", short_term_memory: "", long_term_memory: "",
  communication_ability: "", orientation_person: "", orientation_place: "", orientation_time: "",
  // Medical & PCP
  current_diagnoses: "", medications_list: "", medical_allergies: "", physician_name: "", physician_phone: "",
  pcp_established_duration: "", next_appointment_details: "", chca_referral: "", other_providers: "",
  other_upcoming_appointments: "",
  // Psychiatric & behaviors
  mental_health_history: false, mental_health_diagnosis: "", suicidal_ideation: "", suicidal_attempts: "",
  psych_most_recent_episode: "", suicide_risk: "", psych_behaviors_symptoms: "", psych_meds_prescribed: "",
  psych_prn_medications: "", mental_health_agency_linked: "", mental_health_agency_name: "",
  psychiatrist_name: "", psychiatrist_phone: "", case_manager_name: "", case_manager_phone: "",
  psych_next_appointment: "", emotional_status: "", elopement_risk: "",
  behavior_wandering: "", behavior_aggression_verbal: "", behavior_aggression_physical: "", behavior_other: "",
  // Conditions
  diabetes_insulin: "", diabetes_insulin_frequency: "", diabetes_self_managed: "", diabetes_care_plan: "",
  diet_type: "", fluid_consistency: "", feeding_assistance: false, dietary_preferences: "", food_allergies: "",
  weight_loss: false, weight_loss_details: "", history_of_choking: "",
  dialysis: false, dialysis_schedule: "", dialysis_chair_time: "", dialysis_clinic_name: "",
  dialysis_clinic_phone: "", dialysis_clinic_address: "", dialysis_transport_provider: "", dialysis_transport_phone: "",
  wound_location: "", wound_stage: "", wound_treatment: "", wound_details: "", wound_provider: "",
  wound_treatment_frequency: "", wound_provider_phone: "",
  // Substance & legal
  substance_tobacco: "", substance_tobacco_buyer: "", substance_marijuana: "", substance_alcohol: "",
  substance_methadone: "", substance_methadone_treatment: "", substance_clinic_name: "", substance_clinic_phone: "",
  substance_other: "", substance_other_frequency: "", substance_history: "", substance_sobriety_length: "", smoking: false,
  legal_history_when: "", legal_conviction_type: "", legal_current_status: "", legal_other_details: "",
  // About me
  likes: "", dislikes: "", triggers: "", what_helps: "", preferred_activities: "", social_history: "",
  environmental_preference: "",
  // Independence & logistics
  known_complainer: "", owns_cell_phone: "", cell_phone_number: "", visitation_restrictions: "",
  visitation_restricted_who: "", can_leave_unassisted: "", form_602a_marked_correctly: "", transportation_form: "",
  has_vehicle: "", valid_drivers_license: "", valid_vehicle_registration: "", active_vehicle_insurance: "",
  routine_appointments_outings: "",
  // Care services & transition
  home_health_hospice_name: "", home_health_hospice_phone: "", hospice_enrolled: false, hospice_agency: "",
  dme: "", dme_received: "", incontinent_supplies: "", incontinent_supplies_responsible: "",
  incontinent_supplies_phone: "", oxygen_flow_rate: "", oxygen_self_managed: "", oxygen_company: "",
  oxygen_company_phone: "", long_term_transition_plan: "",
  // Recommendation & sign-off
  recommendation: "", conditions_required: "", not_recommended_reason: "", assessment_notes: "",
  assessment_date: "", assessment_location: "", assessor_name: "",
  internal_placement_member: "", outside_placement_agent: "", outside_placement_agent_phone: "",
  // Authorization & payer (existing columns preserved)
  payer_type_confirmed: "", insurance_id: "", auth_number: "", auth_start_date: "", auth_end_date: "",
  placement_rate_agreed: "",
};

// Existing columns that are genuinely boolean in the DB — kept as checkboxes.
const KNOWN_BOOLEANS = ["interpreter_needed", "mental_health_history", "feeding_assistance", "weight_loss", "dialysis", "hospice_enrolled", "smoking"];

export default function InPersonAssessmentForm({ open, onOpenChange, leadId, existing, onSaved, lead, onLaunchSupplemental }) {
  const [section, setSection] = useState(0);
  const [form, setForm] = useState(emptyForm);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole } = useActor();

  // Responsible-party display comes from the pre-assessment record if present.
  const { data: preAssessments = [] } = useQuery({
    queryKey: ["pre-assessment", leadId],
    queryFn: () => base44.entities.PreAssessment.filter({ resident_id: leadId }),
    enabled: open && !!leadId,
  });
  const preAssessment = preAssessments[0];

  useEffect(() => {
    if (existing) {
      const merged = { ...emptyForm, ...existing };
      // fall_history is a boolean column rendered as a Yes/No control.
      if (typeof existing.fall_history === "boolean") merged.fall_history = existing.fall_history ? "Yes" : "No";
      setForm(merged);
    } else {
      setForm(emptyForm);
    }
    setSection(0);
  }, [existing, open]);

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));
  const isNA = (field) => form[field] === "N/A";
  const naToggle = (field) => (checked) => setForm(p => ({ ...p, [field]: checked ? "N/A" : "" }));

  // Computed age + under-60 watch flag (display only; never blocks submit).
  const age = computeAge(lead?.date_of_birth);
  const under60 = age != null && age < 60;
  // Stage 3/4 pressure injury is a prohibited condition (flag only).
  const wound34 = form.wound_stage === "Stage 3" || form.wound_stage === "Stage 4";

  // Required before submit, tracked per tab so we can show contextual markers
  // (inline note under the field, a dot on its tab) instead of a global banner.
  const [showRequiredHint, setShowRequiredHint] = useState(false);
  const weightMissing = form.weight_lbs === "" || form.weight_lbs == null;
  const fallMissing = !form.fall_history;
  const elopementMissing = !form.elopement_risk;
  const missingTabs = [];
  if (weightMissing) missingTabs.push("Demographics");
  if (fallMissing) missingTabs.push("Mobility & ADLs");
  if (elopementMissing) missingTabs.push("Psychiatric");
  const allRequiredFilled = missingTabs.length === 0;

  const mutation = useMutation({
    mutationFn: async (data) => {
      const now = new Date().toISOString();
      const payload = { ...data };
      // fall_history -> real boolean for its boolean column.
      payload.fall_history = data.fall_history === "Yes" ? true : data.fall_history === "No" ? false : null;

      const record = existing
        ? await base44.entities.InPersonAssessment.update(existing.id, payload)
        : await base44.entities.InPersonAssessment.create({ ...payload, resident_id: leadId, status: "complete", completed_at: now });

      // Advance the lead: full_assessment -> decision.
      await base44.entities.Lead.update(leadId, { status: "decision", last_activity_at: now });
      const actor = { lead_id: leadId, actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now };
      await base44.entities.LeadEvent.create({
        ...actor, event_type: "stage_change", from_stage: "full_assessment", to_stage: "decision",
      });
      if (under60) {
        await base44.entities.LeadEvent.create({
          ...actor, event_type: "flag", severity: "watch", detail: "Under 60 — eligibility review needed",
        });
      }
      if (wound34) {
        await base44.entities.LeadEvent.create({
          ...actor, event_type: "flag", severity: "high", detail: "Stage 3/4 wound — prohibited condition",
        });
      }
      return record;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inperson-assessment", leadId] });
      qc.invalidateQueries({ queryKey: ["lead", leadId] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      toast({ title: "Full assessment saved — advanced to Decision" });
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => {
      console.error("Full assessment save failed:", err);
      toast({ title: "Couldn't save assessment", description: err?.message || String(err), variant: "destructive" });
    },
  });

  // ---- Field render helpers (called as functions, NOT <Comp/>, so the stable
  // module-scope element types underneath don't remount and lose input focus) --
  const T = ({ label, field, multiline, rows, type, placeholder }) => (
    <NAField
      label={label} value={form[field]} onChange={f(field)}
      naActive={isNA(field)} onToggleNA={naToggle(field)}
      multiline={multiline} rows={rows} type={type} placeholder={placeholder}
    />
  );
  const Plain = ({ label, field, type, placeholder }) => (
    <Field label={label}>
      <Input type={type} value={form[field]} onChange={f(field)} placeholder={placeholder} className="h-11 text-base" />
    </Field>
  );
  const Sel = ({ label, field, options }) => (
    <Field label={label}>
      <Select value={form[field]} onValueChange={fs(field)}>
        <SelectTrigger className="h-11 text-base"><SelectValue placeholder="Select" /></SelectTrigger>
        <SelectContent>{options.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  );
  const YN = ({ label, field }) => Sel({ label, field, options: ["Yes", "No"] });
  const Bool = ({ label, field }) => (
    <div className="flex items-center gap-2 py-1">
      <Checkbox id={field} className="h-5 w-5" checked={!!form[field]} onCheckedChange={fb(field)} />
      <label htmlFor={field} className="text-sm cursor-pointer">{label}</label>
    </div>
  );
  const RO = (label, value) => (
    <div className="flex justify-between gap-3 text-sm py-0.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-foreground text-right">{value || value === 0 ? value : "—"}</span>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl flex flex-col gap-0 p-0 overflow-hidden h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[90vh]">
        <DialogHeader className="px-4 pt-4 shrink-0">
          <DialogTitle>Full Assessment</DialogTitle>
          <div className="flex items-center gap-2 mt-1 text-sm">
            <span className="text-muted-foreground">Age:</span>
            <span className="font-semibold text-foreground">{age != null ? age : "—"}</span>
          </div>
          {under60 && (
            <div className="flex items-start gap-2 mt-1 rounded-md bg-amber-50 text-amber-800 px-2.5 py-1.5 text-xs">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>Under 60 — RCFE admission requires DSS-determined compatible needs; flag for review.</span>
            </div>
          )}
          <div className="flex gap-1 overflow-x-auto mt-2 pb-1">
            {SECTIONS.map((s, i) => (
              <button key={s} onClick={() => setSection(i)}
                className={`text-xs px-2.5 py-1 rounded-full border whitespace-nowrap transition-colors ${i === section ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary"}`}>
                {s}
                {missingTabs.includes(s) && (
                  <span className="ml-1 text-red-500" aria-label="required field missing">●</span>
                )}
              </button>
            ))}
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-2 space-y-3">
          {/* 1) Demographics & Contacts */}
          {section === 0 && (
            <>
              <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-0.5">
                <SubHead>From lead / pre-screen (read-only)</SubHead>
                {RO("First name", lead?.first_name)}
                {RO("Last name", lead?.last_name)}
                {RO("Age", age)}
                {RO("Gender", lead?.gender)}
                {RO("Insurance provider", lead?.insurance_provider)}
                {RO("Insurance ID", lead?.insurance_id)}
                {RO("Monthly income", lead?.income_monthly)}
                {RO("Income source", lead?.income_source)}
                {preAssessment && (
                  <>
                    {RO("Responsible party", preAssessment.rp_name)}
                    {RO("RP relationship", preAssessment.rp_relationship)}
                    {RO("RP phone", preAssessment.rp_phone_primary)}
                  </>
                )}
              </div>
              <div>
                <Field label="Weight (lbs) *"><Input type="number" inputMode="decimal" value={form.weight_lbs} onChange={f("weight_lbs")} className="h-11 text-base" /></Field>
                {weightMissing && <p className="text-xs text-red-600 mt-1">Required</p>}
              </div>
              {T({ label: "Height", field: "height", placeholder: "e.g. 5'6\"" })}
              {Plain({ label: "SSN", field: "ssn" })}
              {T({ label: "Responsible hospital", field: "responsible_hospital" })}
              {YN({ label: "APS involvement", field: "aps_involvement" })}
              {Sel({ label: "DNR status", field: "dnr_status", options: ["Full Code", "DNR", "DNR/DNI", "POLST on file", "Unknown"] })}
              {YN({ label: "DNR form on file", field: "dnr_form_on_file" })}
              {T({ label: "Religious preference", field: "religious_preference" })}
              {T({ label: "Primary language", field: "primary_language" })}
              {Bool({ label: "Interpreter needed", field: "interpreter_needed" })}
              {T({ label: "Payee name", field: "payee_name" })}
              {Plain({ label: "Payee phone", field: "payee_phone" })}
              {Plain({ label: "Payee email", field: "payee_email" })}
            </>
          )}

          {/* 2) Background */}
          {section === 1 && (
            <>
              {T({ label: "Hospital treatment for", field: "hospital_treatment_for", multiline: true })}
              {T({ label: "Hospitalizations (last 6 mo)", field: "hospitalizations_6mo" })}
              {T({ label: "Recent hospitalizations", field: "recent_hospitalizations", multiline: true, rows: 2 })}
              {T({ label: "Previous living situation", field: "previous_living_situation" })}
              {T({ label: "Prior contact person", field: "prior_contact_person" })}
              {T({ label: "Cannot return reason", field: "cannot_return_reason", multiline: true })}
            </>
          )}

          {/* 3) Mobility, Transfer & ADLs */}
          {section === 2 && (
            <>
              {Sel({ label: "Ambulatory status", field: "ambulatory_status", options: ["Independent", "With assistance", "Non-ambulatory", "Bedridden"] })}
              {Sel({ label: "Transfer ability", field: "transfer_ability", options: ["Independent", "1-person assist", "2-person assist", "Hoyer lift required"] })}
              {Sel({ label: "Fall history *", field: "fall_history", options: ["Yes", "No"] })}
              {fallMissing && <p className="text-xs text-red-600 -mt-1">Required</p>}
              {Plain({ label: "Fall count", field: "fall_count", type: "number" })}
              {T({ label: "Fall circumstances", field: "fall_circumstances" })}
              {Sel({ label: "Fall risk", field: "fall_risk", options: RISK_OPTIONS })}
              {Sel({ label: "Grip strength", field: "grip_strength", options: ["Normal", "Reduced", "Significantly impaired"] })}
              {Sel({ label: "Skin integrity", field: "skin_integrity", options: ["Intact", "Minor breakdown", "Active wounds"] })}
              <SubHead>ADLs</SubHead>
              {Sel({ label: "Bathing", field: "adl_bathing", options: ADL_OPTIONS })}
              {Sel({ label: "Dressing", field: "adl_dressing", options: ADL_OPTIONS })}
              {Sel({ label: "Grooming", field: "adl_grooming", options: ADL_OPTIONS })}
              {Sel({ label: "Toileting", field: "adl_toileting", options: ADL_OPTIONS })}
              {Sel({ label: "Eating", field: "adl_eating", options: ADL_OPTIONS })}
              {Sel({ label: "Meal prep", field: "adl_meal_prep", options: ADL_OPTIONS })}
              {Sel({ label: "Medication mgmt", field: "adl_medication_mgmt", options: ADL_OPTIONS })}
              {Sel({ label: "Continence", field: "adl_continence", options: ["Continent", "Occasionally incontinent", "Incontinent"] })}
              {T({ label: "Continence type", field: "adl_continence_type" })}
            </>
          )}

          {/* 4) Cognition & Orientation */}
          {section === 3 && (
            <>
              {Sel({ label: "Cognitive status", field: "cognitive_status", options: ["Independent", "Mild impairment", "Moderate impairment", "Severe impairment"] })}
              {Sel({ label: "Cognition diagnosis", field: "cognition_diagnosis", options: ["Dementia", "Alzheimer's", "Traumatic Brain Injury", "Other", "None"] })}
              {Sel({ label: "Short-term memory", field: "short_term_memory", options: IMPAIR_OPTIONS })}
              {Sel({ label: "Long-term memory", field: "long_term_memory", options: IMPAIR_OPTIONS })}
              {Sel({ label: "Communication ability", field: "communication_ability", options: ["Verbal", "Limited verbal", "Non-verbal"] })}
              {Sel({ label: "Oriented to person", field: "orientation_person", options: ["Oriented", "Disoriented"] })}
              {Sel({ label: "Oriented to place", field: "orientation_place", options: ["Oriented", "Disoriented"] })}
              {Sel({ label: "Oriented to time", field: "orientation_time", options: ["Oriented", "Disoriented"] })}
            </>
          )}

          {/* 5) Medical & PCP */}
          {section === 4 && (
            <>
              {T({ label: "Current diagnoses", field: "current_diagnoses", multiline: true })}
              {T({ label: "Medications list", field: "medications_list", multiline: true })}
              {T({ label: "Allergies", field: "medical_allergies" })}
              {T({ label: "Physician name", field: "physician_name" })}
              {Plain({ label: "Physician phone", field: "physician_phone" })}
              {T({ label: "PCP established duration", field: "pcp_established_duration" })}
              {T({ label: "Next appointment details", field: "next_appointment_details" })}
              {YN({ label: "CHCA referral", field: "chca_referral" })}
              {T({ label: "Other providers", field: "other_providers", multiline: true })}
              {T({ label: "Other upcoming appointments", field: "other_upcoming_appointments", multiline: true })}
            </>
          )}

          {/* 6) Psychiatric & Behaviors */}
          {section === 5 && (
            <>
              {Bool({ label: "Mental health history", field: "mental_health_history" })}
              {T({ label: "Mental health diagnosis", field: "mental_health_diagnosis" })}
              {YN({ label: "Suicidal ideation", field: "suicidal_ideation" })}
              {YN({ label: "Suicidal attempts", field: "suicidal_attempts" })}
              {T({ label: "Most recent episode", field: "psych_most_recent_episode" })}
              {Sel({ label: "Suicide risk screening", field: "suicide_risk", options: ["Screened negative", "Screened positive"] })}
              {T({ label: "Behaviors / symptoms", field: "psych_behaviors_symptoms", multiline: true })}
              {T({ label: "Psych meds prescribed", field: "psych_meds_prescribed", multiline: true })}
              {T({ label: "PRN medications", field: "psych_prn_medications" })}
              {YN({ label: "Linked to mental-health agency", field: "mental_health_agency_linked" })}
              {T({ label: "Mental-health agency name", field: "mental_health_agency_name" })}
              {T({ label: "Psychiatrist name", field: "psychiatrist_name" })}
              {Plain({ label: "Psychiatrist phone", field: "psychiatrist_phone" })}
              {T({ label: "Case manager", field: "case_manager_name" })}
              {Plain({ label: "Case manager phone", field: "case_manager_phone" })}
              {T({ label: "Next psych appointment", field: "psych_next_appointment" })}
              {Sel({ label: "Emotional status", field: "emotional_status", options: ["Calm", "Anxious", "Depressed", "Agitated", "Appropriate"] })}
              {Sel({ label: "Elopement risk *", field: "elopement_risk", options: RISK_OPTIONS })}
              {elopementMissing && <p className="text-xs text-red-600 -mt-1">Required</p>}
              <SubHead>Behaviors</SubHead>
              {YN({ label: "Wandering", field: "behavior_wandering" })}
              {YN({ label: "Aggression — verbal", field: "behavior_aggression_verbal" })}
              {YN({ label: "Aggression — physical", field: "behavior_aggression_physical" })}
              {T({ label: "Other behaviors", field: "behavior_other" })}
              <div className="flex flex-col gap-2 pt-1">
                <Button variant="outline" size="sm" className="justify-start" onClick={() => onLaunchSupplemental?.("dementia")}>
                  <Brain className="w-3.5 h-3.5 mr-1.5" />Open Dementia Assessment<ExternalLink className="w-3 h-3 ml-auto" />
                </Button>
                <Button variant="outline" size="sm" className="justify-start" onClick={() => onLaunchSupplemental?.("mental_health")}>
                  <Brain className="w-3.5 h-3.5 mr-1.5" />Open Mental Health Assessment<ExternalLink className="w-3 h-3 ml-auto" />
                </Button>
              </div>
            </>
          )}

          {/* 7) Conditions */}
          {section === 6 && (
            <>
              <SubHead>Diabetes</SubHead>
              {YN({ label: "Insulin", field: "diabetes_insulin" })}
              {T({ label: "Insulin frequency", field: "diabetes_insulin_frequency" })}
              {YN({ label: "Self-managed", field: "diabetes_self_managed" })}
              {T({ label: "Care plan", field: "diabetes_care_plan", multiline: true })}
              <SubHead>Diet / nutrition</SubHead>
              {Sel({ label: "Diet type", field: "diet_type", options: ["Regular", "Mechanical soft", "Pureed", "Liquid", "Diabetic", "Other"] })}
              {Sel({ label: "Fluid consistency", field: "fluid_consistency", options: ["Thin", "Nectar thick", "Honey thick", "Pudding thick"] })}
              {Bool({ label: "Feeding assistance", field: "feeding_assistance" })}
              {T({ label: "Dietary preferences", field: "dietary_preferences" })}
              {T({ label: "Food allergies", field: "food_allergies" })}
              {Bool({ label: "Recent weight loss", field: "weight_loss" })}
              {T({ label: "Weight loss details", field: "weight_loss_details" })}
              <SubHead>Choking</SubHead>
              {YN({ label: "History of choking", field: "history_of_choking" })}
              <SubHead>Dialysis</SubHead>
              {Bool({ label: "Dialysis", field: "dialysis" })}
              {T({ label: "Schedule", field: "dialysis_schedule" })}
              {T({ label: "Chair time", field: "dialysis_chair_time" })}
              {T({ label: "Clinic name", field: "dialysis_clinic_name" })}
              {Plain({ label: "Clinic phone", field: "dialysis_clinic_phone" })}
              {T({ label: "Clinic address", field: "dialysis_clinic_address" })}
              {T({ label: "Transport provider", field: "dialysis_transport_provider" })}
              {Plain({ label: "Transport phone", field: "dialysis_transport_phone" })}
              <SubHead>Wounds</SubHead>
              {T({ label: "Wound location", field: "wound_location" })}
              {Sel({ label: "Wound stage", field: "wound_stage", options: WOUND_STAGES })}
              {wound34 && (
                <div className="flex items-start gap-2 rounded-md bg-red-50 text-red-700 px-2.5 py-1.5 text-xs">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>Stage 3/4 pressure injury is a prohibited condition — flag for review.</span>
                </div>
              )}
              {T({ label: "Wound treatment", field: "wound_treatment" })}
              {T({ label: "Wound details", field: "wound_details", multiline: true })}
              {T({ label: "Wound provider", field: "wound_provider" })}
              {T({ label: "Treatment frequency", field: "wound_treatment_frequency" })}
              {Plain({ label: "Wound provider phone", field: "wound_provider_phone" })}
            </>
          )}

          {/* 8) Substance & Legal */}
          {section === 7 && (
            <>
              <SubHead>Substance use</SubHead>
              {YN({ label: "Tobacco", field: "substance_tobacco" })}
              {T({ label: "Tobacco buyer", field: "substance_tobacco_buyer" })}
              {YN({ label: "Marijuana", field: "substance_marijuana" })}
              {YN({ label: "Alcohol", field: "substance_alcohol" })}
              {YN({ label: "Methadone", field: "substance_methadone" })}
              {T({ label: "Methadone treatment", field: "substance_methadone_treatment" })}
              {T({ label: "Clinic name", field: "substance_clinic_name" })}
              {Plain({ label: "Clinic phone", field: "substance_clinic_phone" })}
              {T({ label: "Other substances", field: "substance_other" })}
              {T({ label: "Other frequency", field: "substance_other_frequency" })}
              {T({ label: "Substance history", field: "substance_history", multiline: true })}
              {T({ label: "Sobriety length", field: "substance_sobriety_length" })}
              {Bool({ label: "Smoking", field: "smoking" })}
              <SubHead>Legal</SubHead>
              {T({ label: "History — when", field: "legal_history_when" })}
              {T({ label: "Conviction type", field: "legal_conviction_type" })}
              {T({ label: "Current status", field: "legal_current_status" })}
              {T({ label: "Other details", field: "legal_other_details", multiline: true })}
            </>
          )}

          {/* 9) About Me */}
          {section === 8 && (
            <>
              {T({ label: "Likes", field: "likes", multiline: true })}
              {T({ label: "Dislikes", field: "dislikes", multiline: true })}
              {T({ label: "Triggers", field: "triggers", multiline: true })}
              {T({ label: "What helps", field: "what_helps", multiline: true })}
              {T({ label: "Preferred activities", field: "preferred_activities" })}
              {T({ label: "Social history", field: "social_history", multiline: true })}
              {Sel({ label: "Environmental preference", field: "environmental_preference", options: ["Private room", "Shared room", "No preference"] })}
            </>
          )}

          {/* 10) Independence & Logistics */}
          {section === 9 && (
            <>
              {YN({ label: "Known complainer", field: "known_complainer" })}
              {YN({ label: "Owns cell phone", field: "owns_cell_phone" })}
              {Plain({ label: "Cell phone number", field: "cell_phone_number" })}
              {YN({ label: "Visitation restrictions", field: "visitation_restrictions" })}
              {T({ label: "Restricted — who", field: "visitation_restricted_who" })}
              {YN({ label: "Can leave unassisted", field: "can_leave_unassisted" })}
              {YN({ label: "602A marked correctly", field: "form_602a_marked_correctly" })}
              {YN({ label: "Transportation form", field: "transportation_form" })}
              {YN({ label: "Has vehicle", field: "has_vehicle" })}
              {YN({ label: "Valid driver's license", field: "valid_drivers_license" })}
              {YN({ label: "Valid vehicle registration", field: "valid_vehicle_registration" })}
              {YN({ label: "Active vehicle insurance", field: "active_vehicle_insurance" })}
              {T({ label: "Routine appointments / outings", field: "routine_appointments_outings", multiline: true })}
            </>
          )}

          {/* 11) Care Services & Transition */}
          {section === 10 && (
            <>
              {T({ label: "Home health / hospice name", field: "home_health_hospice_name" })}
              {Plain({ label: "Home health / hospice phone", field: "home_health_hospice_phone" })}
              {Bool({ label: "Hospice enrolled", field: "hospice_enrolled" })}
              {T({ label: "Hospice agency", field: "hospice_agency" })}
              {YN({ label: "DME", field: "dme" })}
              {YN({ label: "DME received", field: "dme_received" })}
              {YN({ label: "Incontinent supplies", field: "incontinent_supplies" })}
              {T({ label: "Supplies responsible party", field: "incontinent_supplies_responsible" })}
              {Plain({ label: "Supplies phone", field: "incontinent_supplies_phone" })}
              {T({ label: "Oxygen flow rate", field: "oxygen_flow_rate" })}
              {YN({ label: "Oxygen self-managed", field: "oxygen_self_managed" })}
              {T({ label: "Oxygen company", field: "oxygen_company" })}
              {Plain({ label: "Oxygen company phone", field: "oxygen_company_phone" })}
              {T({ label: "Long-term transition plan", field: "long_term_transition_plan", multiline: true })}
            </>
          )}

          {/* 12) Recommendation & Sign-off */}
          {section === 11 && (
            <>
              {Sel({ label: "Recommendation", field: "recommendation", options: ["Yes", "No", "Conditional"] })}
              {form.recommendation === "Conditional" && T({ label: "Conditions required", field: "conditions_required", multiline: true, rows: 2 })}
              {form.recommendation === "No" && Sel({ label: "Reason not recommended", field: "not_recommended_reason", options: ["Medical complexity too high", "Behavioral risk", "Payer issue", "Facility mismatch", "Other"] })}
              {T({ label: "Assessment notes", field: "assessment_notes", multiline: true, rows: 4 })}
              {Plain({ label: "Assessment date", field: "assessment_date", type: "date" })}
              {T({ label: "Assessment location", field: "assessment_location" })}
              {T({ label: "Assessor name", field: "assessor_name" })}
              {T({ label: "Internal placement member", field: "internal_placement_member" })}
              {T({ label: "Outside placement agent", field: "outside_placement_agent" })}
              {Plain({ label: "Outside placement agent phone", field: "outside_placement_agent_phone" })}
              <SubHead>Authorization & payer</SubHead>
              {Sel({ label: "Payer type confirmed", field: "payer_type_confirmed", options: ["MasterCare_NFT", "MasterCare_Recup", "MediCal", "Kaiser", "CalAIM", "CalPERS", "ILS", "SSI", "SSA", "PrivatePay", "Other"] })}
              {T({ label: "Insurance ID", field: "insurance_id" })}
              {T({ label: "Auth number", field: "auth_number" })}
              {Plain({ label: "Auth start", field: "auth_start_date", type: "date" })}
              {Plain({ label: "Auth end", field: "auth_end_date", type: "date" })}
              {Plain({ label: "Agreed placement rate ($)", field: "placement_rate_agreed", type: "number" })}
            </>
          )}
        </div>

        <DialogFooter className="px-4 py-3 border-t border-border bg-background shrink-0">
          <div className="w-full space-y-2">
            {showRequiredHint && !allRequiredFilled && (
              <p className="text-xs text-red-600">Still required on: {missingTabs.join(", ")}</p>
            )}
            <div className="flex items-center justify-between w-full">
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setSection(s => Math.max(0, s - 1))} disabled={section === 0}>← Prev</Button>
                <Button variant="outline" size="sm" onClick={() => setSection(s => Math.min(SECTIONS.length - 1, s + 1))} disabled={section === SECTIONS.length - 1}>Next →</Button>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button
                  onClick={() => {
                    // Looks disabled until required fields are filled; clicking
                    // while incomplete surfaces which tabs still need attention.
                    if (!allRequiredFilled) { setShowRequiredHint(true); return; }
                    mutation.mutate(form);
                  }}
                  disabled={mutation.isPending || section < SECTIONS.length - 1}
                  className={!allRequiredFilled ? "opacity-60" : ""}
                >
                  {mutation.isPending ? "Saving..." : "Save & Complete"}
                </Button>
              </div>
            </div>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
