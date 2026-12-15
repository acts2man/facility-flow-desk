import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertTriangle, Brain, ExternalLink, Check, User, ClipboardList, Activity,
  Stethoscope, HeartPulse, ClipboardCheck, Scale, Smile, Car, HeartHandshake, CheckCircle2,
} from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { PlacementReadOnly, PayerReadOnly } from "@/components/assessment/LeadFactsReadOnly";
import { buildInPersonPayload, inPersonFormFromRow, previouslyEntered, formIsDirty, mayLeaveForLeadCard } from "@/lib/assessmentLeadFacts";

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
const PAYER_OPTIONS = ["MasterCare_NFT", "MasterCare_Recup", "MediCal", "Kaiser", "CalAIM", "CalPERS", "ILS", "SSI", "SSA", "PrivatePay", "Other"];

// Field keys bound on each tab — drives the per-tab completion check + the
// overall progress bar. (Read-only lead fields are not counted.)
const TAB_FIELDS = [
  ["weight_lbs", "height", "ssn", "responsible_hospital", "aps_involvement", "dnr_status", "dnr_form_on_file", "religious_preference", "primary_language", "interpreter_needed", "payee_name", "payee_phone", "payee_email"],
  ["hospital_treatment_for", "hospitalizations_6mo", "recent_hospitalizations", "previous_living_situation", "prior_contact_person", "cannot_return_reason"],
  ["ambulatory_status", "transfer_ability", "fall_history", "fall_count", "fall_circumstances", "grip_strength", "skin_integrity", "adl_bathing", "adl_dressing", "adl_grooming", "adl_toileting", "adl_eating", "adl_meal_prep", "adl_medication_mgmt", "adl_continence", "adl_continence_type"],
  ["cognitive_status", "cognition_diagnosis", "short_term_memory", "long_term_memory", "communication_ability", "orientation_person", "orientation_place", "orientation_time", "orientation_situation"],
  ["current_diagnoses", "medications_list", "medical_allergies", "physician_name", "physician_phone", "pcp_established_duration", "next_appointment_details", "chca_referral", "other_providers", "other_upcoming_appointments"],
  ["mental_health_history", "mental_health_diagnosis", "suicidal_ideation", "suicidal_attempts", "psych_most_recent_episode", "suicide_risk", "psych_behaviors_symptoms", "psych_meds_prescribed", "psych_prn_medications", "mental_health_agency_linked", "mental_health_agency_name", "psychiatrist_name", "psychiatrist_phone", "case_manager_name", "case_manager_phone", "psych_next_appointment", "emotional_status", "elopement_risk", "behavior_wandering", "behavior_aggression_verbal", "behavior_aggression_physical", "behavior_other"],
  ["diabetes_insulin", "diabetes_insulin_frequency", "diabetes_self_managed", "diabetes_care_plan", "diet_type", "fluid_consistency", "feeding_assistance", "dietary_preferences", "food_allergies", "weight_loss", "weight_loss_details", "history_of_choking", "dialysis", "dialysis_schedule", "dialysis_chair_time", "dialysis_clinic_name", "dialysis_clinic_phone", "dialysis_clinic_address", "dialysis_transport_provider", "dialysis_transport_phone", "wounds_present", "wound_location", "wound_stage", "wound_treatment", "wound_details", "wound_provider", "wound_treatment_frequency", "wound_provider_phone"],
  ["substance_tobacco", "substance_tobacco_buyer", "substance_marijuana", "substance_alcohol", "substance_methadone", "substance_methadone_treatment", "substance_clinic_name", "substance_clinic_phone", "substance_other", "substance_other_frequency", "substance_history", "substance_sobriety_length", "smoking", "legal_history_when", "legal_conviction_type", "legal_current_status", "legal_other_details"],
  ["likes", "dislikes", "triggers", "what_helps", "preferred_activities", "social_history", "environmental_preference"],
  ["known_complainer", "owns_cell_phone", "cell_phone_number", "visitation_restrictions", "visitation_restricted_who", "can_leave_unassisted", "form_602a_marked_correctly", "transportation_form", "has_vehicle", "valid_drivers_license", "valid_vehicle_registration", "active_vehicle_insurance", "routine_appointments_outings"],
  ["home_health_hospice_name", "home_health_hospice_phone", "hospice_enrolled", "hospice_agency", "dme", "dme_received", "incontinent_supplies", "incontinent_supplies_responsible", "incontinent_supplies_phone", "oxygen_flow_rate", "oxygen_self_managed", "oxygen_company", "oxygen_company_phone", "long_term_transition_plan"],
  ["recommendation", "conditions_required", "not_recommended_reason", "assessment_notes", "assessment_date", "assessment_location", "assessor_name", "payer_type_confirmed", "insurance_id", "auth_number", "auth_start_date", "auth_end_date", "placement_rate_agreed"],
];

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
function SectionCard({ icon: Icon, title, children }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          {Icon && <Icon className="w-4 h-4 text-primary" />}{title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

// Every column the form binds — existing in_person_assessment columns plus the
// new intake gap columns. Known-existing boolean columns default to false; new
// yes/no fields are STRING values ("Yes"/"No") which Postgres coerces safely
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
  grip_strength: "", skin_integrity: "",
  adl_bathing: "", adl_dressing: "", adl_grooming: "", adl_toileting: "", adl_eating: "",
  adl_meal_prep: "", adl_medication_mgmt: "", adl_continence: "", adl_continence_type: "",
  // Cognition
  cognitive_status: "", cognition_diagnosis: "", short_term_memory: "", long_term_memory: "",
  communication_ability: "", orientation_person: "", orientation_place: "", orientation_time: "", orientation_situation: "",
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
  wounds_present: false,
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
  // Authorization & payer (existing columns preserved)
  payer_type_confirmed: "", insurance_id: "", auth_number: "", auth_start_date: "", auth_end_date: "",
  placement_rate_agreed: "",
  // internal_placement_member, outside_placement_agent and outside_placement_agent_phone
  // are deliberately NOT here: see IN_PERSON_PARKED_KEYS.
};

export default function InPersonAssessmentForm({ open, onOpenChange, leadId, existing, onSaved, lead, onLaunchSupplemental }) {
  const [section, setSection] = useState(0);
  const [form, setForm] = useState(emptyForm);
  // What the form held when it was last loaded; differs from `form` = unsaved changes.
  const [baseline, setBaseline] = useState(emptyForm);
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

  // Payer names for the read-only primary payer (same query key as the lead page).
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: open,
  });

  useEffect(() => {
    // fall_history is a boolean column rendered as a Yes/No control.
    const initial = inPersonFormFromRow(existing, emptyForm);
    setForm(initial);
    setBaseline(initial);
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

  // Conditional reveal triggers. Hidden fields keep their values (still in form
  // state) and save normally once revealed.
  const showDialysis = form.dialysis === true;
  const showInsulin = form.diabetes_insulin === "Yes";
  const showWounds = form.wounds_present === true;
  const showHospiceAgency = form.hospice_enrolled === true;
  const showOxygen = !!form.oxygen_flow_rate && form.oxygen_flow_rate !== "N/A";
  const showMHAgency = form.mental_health_agency_linked === "Yes";
  const showVehicle = form.has_vehicle === "Yes";
  const showVisitWho = form.visitation_restrictions === "Yes";
  const hidden = {
    dialysis_schedule: !showDialysis, dialysis_chair_time: !showDialysis, dialysis_clinic_name: !showDialysis,
    dialysis_clinic_phone: !showDialysis, dialysis_clinic_address: !showDialysis, dialysis_transport_provider: !showDialysis, dialysis_transport_phone: !showDialysis,
    diabetes_insulin_frequency: !showInsulin, diabetes_self_managed: !showInsulin, diabetes_care_plan: !showInsulin,
    wound_location: !showWounds, wound_stage: !showWounds, wound_treatment: !showWounds, wound_details: !showWounds, wound_provider: !showWounds, wound_treatment_frequency: !showWounds, wound_provider_phone: !showWounds,
    hospice_agency: !showHospiceAgency,
    oxygen_self_managed: !showOxygen, oxygen_company: !showOxygen, oxygen_company_phone: !showOxygen,
    mental_health_agency_name: !showMHAgency,
    valid_drivers_license: !showVehicle, valid_vehicle_registration: !showVehicle, active_vehicle_insurance: !showVehicle,
    visitation_restricted_who: !showVisitWho,
    conditions_required: form.recommendation !== "Conditional",
    not_recommended_reason: form.recommendation !== "No",
  };
  const isVisible = (field) => !hidden[field];

  // Completion: a field counts as answered when it has a non-empty value
  // (booleans count as answered). Hidden/inapplicable fields are excluded.
  const answered = (k) => { const v = form[k]; return !(v === "" || v == null); };
  const applicable = (i) => TAB_FIELDS[i].filter(isVisible);
  const tabComplete = (i) => applicable(i).every(answered);
  const allApplicable = TAB_FIELDS.flatMap((_, i) => applicable(i));
  const progressPct = allApplicable.length
    ? Math.round((allApplicable.filter(answered).length / allApplicable.length) * 100)
    : 0;

  const mutation = useMutation({
    mutationFn: async (data) => {
      const now = new Date().toISOString();
      // The three parked columns are never sent: `data` may carry them from
      // `existing`, and an update must leave the saved values exactly as they are.
      // fall_history -> real boolean for its boolean column.
      const payload = buildInPersonPayload(data);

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
  // Tappable option chips for short fixed-choice answers (replaces dropdowns).
  const Chips = ({ label, field, options, hint }) => (
    <Field label={label}>
      <div className="flex flex-wrap gap-2">
        {options.map(o => {
          const selected = form[field] === o;
          return (
            <button
              key={o} type="button" onClick={() => fs(field)(selected ? "" : o)}
              className={`px-3 h-10 rounded-full border text-sm transition-colors ${selected ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-foreground hover:border-primary"}`}
            >
              {o}
            </button>
          );
        })}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Field>
  );
  // Segmented Yes/No. bool=true stores a real boolean; otherwise a "Yes"/"No" string.
  const Toggle = ({ label, field, bool }) => {
    const current = bool ? (form[field] === true ? "Yes" : form[field] === false ? "No" : "") : form[field];
    const choose = (v) => bool ? fb(field)(v === "Yes") : fs(field)(form[field] === v ? "" : v);
    return (
      <Field label={label}>
        <div className="inline-flex rounded-lg border border-border overflow-hidden">
          {["Yes", "No"].map((v) => {
            const sel = current === v;
            const onCls = v === "Yes" ? "bg-emerald-600 text-white" : "bg-slate-600 text-white";
            return (
              <button
                key={v} type="button" onClick={() => choose(v)}
                className={`px-6 h-10 text-sm font-medium transition-colors ${sel ? onCls : "bg-background text-foreground hover:bg-muted"}`}
              >
                {v}
              </button>
            );
          })}
        </div>
      </Field>
    );
  };
  const RO = (label, value) => (
    <div className="flex justify-between gap-3 text-sm py-0.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-foreground text-right">{value || value === 0 ? value : "—"}</span>
    </div>
  );

  // "Change on lead card": ask first when something was typed; false = stay.
  const leaveForLeadCard = () => {
    if (!mayLeaveForLeadCard(formIsDirty(form, baseline), (msg) => window.confirm(msg))) return false;
    onOpenChange(false);
    return true;
  };

  const residentName = [lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || "Resident";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl flex flex-col gap-0 p-0 overflow-hidden h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[90vh]">
        <DialogHeader className="px-4 pt-4 shrink-0 space-y-2">
          <div className="flex items-baseline justify-between gap-2 max-md:pr-8">
            <DialogTitle>Full Assessment</DialogTitle>
            <span className="text-sm text-muted-foreground">{residentName}{age != null ? ` · ${age} yrs` : ""}</span>
          </div>
          {/* Slim overall-completion progress bar */}
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-primary transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <span className="text-xs text-muted-foreground tabular-nums w-9 text-right">{progressPct}%</span>
          </div>
          {under60 && (
            <Badge className="bg-amber-100 text-amber-800 border-0 gap-1 w-fit">
              <AlertTriangle className="w-3 h-3" />Under 60 — DSS-determined compatible needs required; flag for review
            </Badge>
          )}
          {/* Phones: one dropdown instead of a sideways-swiping chip row (no swiping for primary navigation). */}
          <label className="md:hidden block">
            <span className="sr-only">Assessment section</span>
            <select
              value={section}
              onChange={(e) => setSection(Number(e.target.value))}
              className="w-full h-11 rounded-md border border-border bg-background px-3 text-base"
            >
              {SECTIONS.map((s, i) => {
                const needs = missingTabs.includes(s);
                const done = !needs && tabComplete(i);
                return (
                  <option key={s} value={i}>
                    {`${i + 1} of ${SECTIONS.length}: ${s}${done ? " \u2713" : ""}${needs ? " (missing)" : ""}`}
                  </option>
                );
              })}
            </select>
          </label>
          <div className="flex gap-1 overflow-x-auto pb-1 max-md:hidden">
            {SECTIONS.map((s, i) => {
              const needs = missingTabs.includes(s);
              const done = !needs && tabComplete(i);
              return (
                <button key={s} onClick={() => setSection(i)}
                  className={`text-xs px-2.5 py-1 rounded-full border whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1 ${i === section ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:border-primary"}`}>
                  {s}
                  {done && <Check className="w-3 h-3 text-emerald-500" aria-label="complete" />}
                  {needs && <span className="text-red-500" aria-label="required field missing">●</span>}
                </button>
              );
            })}
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4 bg-muted/20">
          {/* 1) Demographics & Contacts */}
          {section === 0 && (
            <>
              <SectionCard icon={User} title="From lead / pre-screen">
                <div className="space-y-0.5">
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
              </SectionCard>
              <SectionCard icon={User} title="Demographics & contacts">
                <div>
                  <Field label="Weight (lbs) *"><Input type="number" inputMode="decimal" value={form.weight_lbs} onChange={f("weight_lbs")} className="h-11 text-base" /></Field>
                  {weightMissing && <p className="text-xs text-red-600 mt-1">Required</p>}
                </div>
                {T({ label: "Height", field: "height", placeholder: "e.g. 5'6\"" })}
                {Plain({ label: "SSN", field: "ssn" })}
                {T({ label: "Responsible hospital", field: "responsible_hospital" })}
                {Toggle({ label: "APS involvement", field: "aps_involvement" })}
                {Chips({ label: "DNR status", field: "dnr_status", options: ["Full Code", "DNR", "DNR/DNI", "POLST on file", "Unknown"] })}
                {Toggle({ label: "DNR form on file", field: "dnr_form_on_file" })}
                {T({ label: "Religious preference", field: "religious_preference" })}
                {T({ label: "Primary language", field: "primary_language" })}
                {Toggle({ label: "Interpreter needed", field: "interpreter_needed", bool: true })}
                {T({ label: "Payee name", field: "payee_name" })}
                {Plain({ label: "Payee phone", field: "payee_phone" })}
                {Plain({ label: "Payee email", field: "payee_email" })}
              </SectionCard>
            </>
          )}

          {/* 2) Background */}
          {section === 1 && (
            <SectionCard icon={ClipboardList} title="Background">
              {T({ label: "Hospital treatment for", field: "hospital_treatment_for", multiline: true })}
              {T({ label: "Hospitalizations (last 6 mo)", field: "hospitalizations_6mo" })}
              {T({ label: "Recent hospitalizations", field: "recent_hospitalizations", multiline: true, rows: 2 })}
              {T({ label: "Previous living situation", field: "previous_living_situation" })}
              {T({ label: "Prior contact person", field: "prior_contact_person" })}
              {T({ label: "Cannot return reason", field: "cannot_return_reason", multiline: true })}
            </SectionCard>
          )}

          {/* 3) Mobility, Transfer & ADLs */}
          {section === 2 && (
            <>
              <SectionCard icon={Activity} title="Mobility & transfer">
                {Chips({ label: "Ambulatory status", field: "ambulatory_status", options: ["Independent", "With assistance", "Non-ambulatory", "Bedridden"] })}
                {Chips({ label: "Transfer ability", field: "transfer_ability", options: ["Independent", "SBA / stand-by assist", "1-person assist", "2-person assist", "Hoyer lift required"] })}
                <div>
                  {Toggle({ label: "Fall history *", field: "fall_history" })}
                  {fallMissing && <p className="text-xs text-red-600 mt-1">Required</p>}
                </div>
                {Plain({ label: "Fall count", field: "fall_count", type: "number" })}
                {T({ label: "Fall circumstances", field: "fall_circumstances" })}
                {Chips({ label: "Grip strength", field: "grip_strength", options: ["Normal", "Reduced", "Significantly impaired"] })}
                {Chips({ label: "Skin integrity", field: "skin_integrity", options: ["Intact", "Minor breakdown", "Active wounds"] })}
              </SectionCard>
              <SectionCard icon={ClipboardCheck} title="ADLs">
                {Chips({ label: "Bathing", field: "adl_bathing", options: ADL_OPTIONS })}
                {Chips({ label: "Dressing", field: "adl_dressing", options: ADL_OPTIONS })}
                {Chips({ label: "Grooming", field: "adl_grooming", options: ADL_OPTIONS })}
                {Chips({ label: "Toileting", field: "adl_toileting", options: ADL_OPTIONS })}
                {Chips({ label: "Eating", field: "adl_eating", options: ADL_OPTIONS })}
                {Chips({ label: "Meal prep", field: "adl_meal_prep", options: ADL_OPTIONS })}
                {Chips({ label: "Medication mgmt", field: "adl_medication_mgmt", options: ADL_OPTIONS })}
                {Chips({ label: "Continence", field: "adl_continence", options: ["Continent", "Occasionally incontinent", "Incontinent"] })}
                {T({ label: "Continence type", field: "adl_continence_type" })}
              </SectionCard>
            </>
          )}

          {/* 4) Cognition & Orientation */}
          {section === 3 && (
            <SectionCard icon={Brain} title="Cognition & orientation">
              {Chips({ label: "Cognitive status", field: "cognitive_status", options: ["Independent", "Mild impairment", "Moderate impairment", "Severe impairment"] })}
              {Chips({ label: "Cognition diagnosis", field: "cognition_diagnosis", options: ["Dementia", "Alzheimer's", "Traumatic Brain Injury", "Other", "None"] })}
              {Chips({ label: "Short-term memory", field: "short_term_memory", options: IMPAIR_OPTIONS })}
              {Chips({ label: "Long-term memory", field: "long_term_memory", options: IMPAIR_OPTIONS })}
              {Chips({ label: "Communication ability", field: "communication_ability", options: ["Verbal", "Limited verbal", "Non-verbal"] })}
              {Chips({ label: "Oriented to person", field: "orientation_person", options: ["Oriented", "Disoriented"] })}
              {Chips({ label: "Oriented to place", field: "orientation_place", options: ["Oriented", "Disoriented"] })}
              {Chips({ label: "Oriented to time", field: "orientation_time", options: ["Oriented", "Disoriented"] })}
              {Chips({ label: "Oriented to situation", field: "orientation_situation", options: ["Oriented", "Disoriented"] })}
            </SectionCard>
          )}

          {/* 5) Medical & PCP */}
          {section === 4 && (
            <SectionCard icon={Stethoscope} title="Medical & PCP">
              {T({ label: "Current diagnoses", field: "current_diagnoses", multiline: true })}
              {T({ label: "Medications list", field: "medications_list", multiline: true })}
              {T({ label: "Allergies", field: "medical_allergies" })}
              {T({ label: "Physician name", field: "physician_name" })}
              {Plain({ label: "Physician phone", field: "physician_phone" })}
              {T({ label: "PCP established duration", field: "pcp_established_duration" })}
              {T({ label: "Next appointment details", field: "next_appointment_details" })}
              {Toggle({ label: "CHCA referral", field: "chca_referral" })}
              {T({ label: "Other providers", field: "other_providers", multiline: true })}
              {T({ label: "Other upcoming appointments", field: "other_upcoming_appointments", multiline: true })}
            </SectionCard>
          )}

          {/* 6) Psychiatric & Behaviors */}
          {section === 5 && (
            <>
              <SectionCard icon={HeartPulse} title="Psychiatric">
                {Toggle({ label: "Mental health history", field: "mental_health_history", bool: true })}
                {T({ label: "Mental health diagnosis", field: "mental_health_diagnosis" })}
                {Toggle({ label: "Suicidal ideation", field: "suicidal_ideation" })}
                {Toggle({ label: "Suicidal attempts", field: "suicidal_attempts" })}
                {T({ label: "Most recent episode", field: "psych_most_recent_episode" })}
                {Chips({ label: "Suicide risk screening", field: "suicide_risk", options: ["Screened negative", "Screened positive"] })}
                {T({ label: "Behaviors / symptoms", field: "psych_behaviors_symptoms", multiline: true })}
                {T({ label: "Psych meds prescribed", field: "psych_meds_prescribed", multiline: true })}
                {T({ label: "PRN medications", field: "psych_prn_medications" })}
                {Toggle({ label: "Linked to mental-health agency", field: "mental_health_agency_linked" })}
                {showMHAgency && T({ label: "Mental-health agency name", field: "mental_health_agency_name" })}
                {T({ label: "Psychiatrist name", field: "psychiatrist_name" })}
                {Plain({ label: "Psychiatrist phone", field: "psychiatrist_phone" })}
                {T({ label: "Case manager", field: "case_manager_name" })}
                {Plain({ label: "Case manager phone", field: "case_manager_phone" })}
                {T({ label: "Next psych appointment", field: "psych_next_appointment" })}
                {Chips({ label: "Emotional status", field: "emotional_status", options: ["Calm", "Anxious", "Depressed", "Agitated", "Appropriate"] })}
                <div>
                  {Chips({ label: "Elopement risk *", field: "elopement_risk", options: RISK_OPTIONS })}
                  {elopementMissing && <p className="text-xs text-red-600 mt-1">Required</p>}
                </div>
              </SectionCard>
              <SectionCard icon={Activity} title="Behaviors">
                {Toggle({ label: "Wandering", field: "behavior_wandering" })}
                {Toggle({ label: "Aggression — verbal", field: "behavior_aggression_verbal" })}
                {Toggle({ label: "Aggression — physical", field: "behavior_aggression_physical" })}
                {T({ label: "Other behaviors", field: "behavior_other" })}
                <div className="flex flex-col gap-2 pt-1">
                  <Button variant="outline" size="sm" className="justify-start" onClick={() => onLaunchSupplemental?.("dementia")}>
                    <Brain className="w-3.5 h-3.5 mr-1.5" />Open Dementia Assessment<ExternalLink className="w-3 h-3 ml-auto" />
                  </Button>
                  <Button variant="outline" size="sm" className="justify-start" onClick={() => onLaunchSupplemental?.("mental_health")}>
                    <Brain className="w-3.5 h-3.5 mr-1.5" />Open Mental Health Assessment<ExternalLink className="w-3 h-3 ml-auto" />
                  </Button>
                </div>
              </SectionCard>
            </>
          )}

          {/* 7) Conditions */}
          {section === 6 && (
            <>
              <SectionCard icon={HeartPulse} title="Diabetes">
                {Toggle({ label: "Insulin", field: "diabetes_insulin" })}
                {showInsulin && T({ label: "Insulin frequency", field: "diabetes_insulin_frequency" })}
                {showInsulin && Toggle({ label: "Self-managed", field: "diabetes_self_managed" })}
                {showInsulin && T({ label: "Care plan", field: "diabetes_care_plan", multiline: true })}
              </SectionCard>
              <SectionCard icon={ClipboardCheck} title="Diet & nutrition">
                {Chips({ label: "Diet type", field: "diet_type", options: ["Regular", "Mechanical soft", "Pureed", "Liquid", "Diabetic", "Other"] })}
                {Chips({ label: "Fluid consistency", field: "fluid_consistency", options: ["Thin", "Nectar thick", "Honey thick", "Pudding thick"] })}
                {Toggle({ label: "Feeding assistance", field: "feeding_assistance", bool: true })}
                {T({ label: "Dietary preferences", field: "dietary_preferences" })}
                {T({ label: "Food allergies", field: "food_allergies" })}
                {Toggle({ label: "Recent weight loss", field: "weight_loss", bool: true })}
                {form.weight_loss && T({ label: "Weight loss details", field: "weight_loss_details" })}
                {Toggle({ label: "History of choking", field: "history_of_choking" })}
              </SectionCard>
              <SectionCard icon={Activity} title="Dialysis">
                {Toggle({ label: "Dialysis", field: "dialysis", bool: true })}
                {showDialysis && T({ label: "Schedule", field: "dialysis_schedule" })}
                {showDialysis && T({ label: "Chair time", field: "dialysis_chair_time" })}
                {showDialysis && T({ label: "Clinic name", field: "dialysis_clinic_name" })}
                {showDialysis && Plain({ label: "Clinic phone", field: "dialysis_clinic_phone" })}
                {showDialysis && T({ label: "Clinic address", field: "dialysis_clinic_address" })}
                {showDialysis && T({ label: "Transport provider", field: "dialysis_transport_provider" })}
                {showDialysis && Plain({ label: "Transport phone", field: "dialysis_transport_phone" })}
              </SectionCard>
              <SectionCard icon={AlertTriangle} title="Wounds">
                {Toggle({ label: "Any wounds?", field: "wounds_present", bool: true })}
                {showWounds && T({ label: "Wound location", field: "wound_location" })}
                {showWounds && Chips({ label: "Wound stage", field: "wound_stage", options: WOUND_STAGES })}
                {wound34 && (
                  <Badge className="bg-red-100 text-red-700 border-0 gap-1 w-fit">
                    <AlertTriangle className="w-3 h-3" />Stage 3/4 pressure injury is a prohibited condition — flag for review
                  </Badge>
                )}
                {showWounds && T({ label: "Wound treatment", field: "wound_treatment" })}
                {showWounds && T({ label: "Wound details", field: "wound_details", multiline: true })}
                {showWounds && T({ label: "Wound provider", field: "wound_provider" })}
                {showWounds && T({ label: "Treatment frequency", field: "wound_treatment_frequency" })}
                {showWounds && Plain({ label: "Wound provider phone", field: "wound_provider_phone" })}
              </SectionCard>
            </>
          )}

          {/* 8) Substance & Legal */}
          {section === 7 && (
            <>
              <SectionCard icon={AlertTriangle} title="Substance use">
                {Toggle({ label: "Tobacco", field: "substance_tobacco" })}
                {T({ label: "Tobacco buyer", field: "substance_tobacco_buyer" })}
                {Toggle({ label: "Marijuana", field: "substance_marijuana" })}
                {Toggle({ label: "Alcohol", field: "substance_alcohol" })}
                {Toggle({ label: "Methadone", field: "substance_methadone" })}
                {T({ label: "Methadone treatment", field: "substance_methadone_treatment" })}
                {T({ label: "Clinic name", field: "substance_clinic_name" })}
                {Plain({ label: "Clinic phone", field: "substance_clinic_phone" })}
                {T({ label: "Other substances", field: "substance_other" })}
                {T({ label: "Other frequency", field: "substance_other_frequency" })}
                {T({ label: "Substance history", field: "substance_history", multiline: true })}
                {T({ label: "Sobriety length", field: "substance_sobriety_length" })}
                {Toggle({ label: "Smoking", field: "smoking", bool: true })}
              </SectionCard>
              <SectionCard icon={Scale} title="Legal">
                {T({ label: "History — when", field: "legal_history_when" })}
                {T({ label: "Conviction type", field: "legal_conviction_type" })}
                {T({ label: "Current status", field: "legal_current_status" })}
                {T({ label: "Other details", field: "legal_other_details", multiline: true })}
              </SectionCard>
            </>
          )}

          {/* 9) About Me */}
          {section === 8 && (
            <SectionCard icon={Smile} title="About me">
              {T({ label: "Likes", field: "likes", multiline: true })}
              {T({ label: "Dislikes", field: "dislikes", multiline: true })}
              {T({ label: "Triggers", field: "triggers", multiline: true })}
              {T({ label: "What helps", field: "what_helps", multiline: true })}
              {T({ label: "Preferred activities", field: "preferred_activities" })}
              {T({ label: "Social history", field: "social_history", multiline: true })}
              {Chips({ label: "Environmental preference", field: "environmental_preference", options: ["Private room", "Shared room", "No preference"] })}
            </SectionCard>
          )}

          {/* 10) Independence & Logistics */}
          {section === 9 && (
            <SectionCard icon={Car} title="Independence & logistics">
              {Toggle({ label: "Known complainer", field: "known_complainer" })}
              {Toggle({ label: "Owns cell phone", field: "owns_cell_phone" })}
              {Plain({ label: "Cell phone number", field: "cell_phone_number" })}
              {Toggle({ label: "Visitation restrictions", field: "visitation_restrictions" })}
              {showVisitWho && T({ label: "Restricted — who", field: "visitation_restricted_who" })}
              {Toggle({ label: "Can leave unassisted", field: "can_leave_unassisted" })}
              {Toggle({ label: "602A marked correctly", field: "form_602a_marked_correctly" })}
              {Toggle({ label: "Transportation form", field: "transportation_form" })}
              {Toggle({ label: "Has vehicle", field: "has_vehicle" })}
              {showVehicle && Toggle({ label: "Valid driver's license", field: "valid_drivers_license" })}
              {showVehicle && Toggle({ label: "Valid vehicle registration", field: "valid_vehicle_registration" })}
              {showVehicle && Toggle({ label: "Active vehicle insurance", field: "active_vehicle_insurance" })}
              {T({ label: "Routine appointments / outings", field: "routine_appointments_outings", multiline: true })}
            </SectionCard>
          )}

          {/* 11) Care Services & Transition */}
          {section === 10 && (
            <SectionCard icon={HeartHandshake} title="Care services & transition">
              {T({ label: "Home health / hospice name", field: "home_health_hospice_name" })}
              {Plain({ label: "Home health / hospice phone", field: "home_health_hospice_phone" })}
              {Toggle({ label: "Hospice enrolled", field: "hospice_enrolled", bool: true })}
              {showHospiceAgency && T({ label: "Hospice agency", field: "hospice_agency" })}
              {Toggle({ label: "DME", field: "dme" })}
              {Toggle({ label: "DME received", field: "dme_received" })}
              {Toggle({ label: "Incontinent supplies", field: "incontinent_supplies" })}
              {T({ label: "Supplies responsible party", field: "incontinent_supplies_responsible" })}
              {Plain({ label: "Supplies phone", field: "incontinent_supplies_phone" })}
              {T({ label: "Oxygen flow rate", field: "oxygen_flow_rate", hint: "Oxygen company fields unlock when a flow rate is entered." })}
              {showOxygen && Toggle({ label: "Oxygen self-managed", field: "oxygen_self_managed" })}
              {showOxygen && T({ label: "Oxygen company", field: "oxygen_company" })}
              {showOxygen && Plain({ label: "Oxygen company phone", field: "oxygen_company_phone" })}
              {T({ label: "Long-term transition plan", field: "long_term_transition_plan", multiline: true })}
            </SectionCard>
          )}

          {/* 12) Recommendation & Sign-off */}
          {section === 11 && (
            <>
              <SectionCard icon={CheckCircle2} title="Recommendation">
                {Chips({ label: "Recommendation", field: "recommendation", options: ["Yes", "No", "Conditional"] })}
                {form.recommendation === "Conditional" && T({ label: "Conditions required", field: "conditions_required", multiline: true, rows: 2 })}
                {form.recommendation === "No" && Chips({ label: "Reason not recommended", field: "not_recommended_reason", options: ["Medical complexity too high", "Behavioral risk", "Payer issue", "Facility mismatch", "Other"] })}
                {T({ label: "Assessment notes", field: "assessment_notes", multiline: true, rows: 4 })}
                {Plain({ label: "Assessment date", field: "assessment_date", type: "date" })}
                {T({ label: "Assessment location", field: "assessment_location" })}
                {T({ label: "Assessor name", field: "assessor_name" })}
              </SectionCard>
              <SectionCard icon={HeartHandshake} title="Placement">
                <PlacementReadOnly lead={lead} leadId={leadId} onNavigate={leaveForLeadCard} />
                {[
                  ["Internal placement member", existing?.internal_placement_member],
                  ["Outside placement agent", existing?.outside_placement_agent],
                  ["Outside placement agent phone", existing?.outside_placement_agent_phone],
                ].map(([label, value]) => previouslyEntered(value, label) && (
                  <p key={label} className="text-sm text-muted-foreground">{previouslyEntered(value, label)}</p>
                ))}
              </SectionCard>
              <SectionCard icon={Scale} title="Authorization & payer">
                <Field label="Primary payer (from lead card)">
                  <PayerReadOnly lead={lead} payerAliases={payerAliases} leadId={leadId} onNavigate={leaveForLeadCard} />
                </Field>
                {Chips({ label: "Payer type confirmed", field: "payer_type_confirmed", options: PAYER_OPTIONS })}
                {T({ label: "Insurance ID", field: "insurance_id" })}
                {T({ label: "Auth number", field: "auth_number" })}
                {Plain({ label: "Auth start", field: "auth_start_date", type: "date" })}
                {Plain({ label: "Auth end", field: "auth_end_date", type: "date" })}
                {Plain({ label: "Agreed monthly rate ($)", field: "placement_rate_agreed", type: "number" })}
              </SectionCard>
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
