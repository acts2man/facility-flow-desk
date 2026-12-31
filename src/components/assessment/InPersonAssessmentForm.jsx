import React, { useState, useEffect, useId, useRef, useCallback, cloneElement, isValidElement } from "react";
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
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertTriangle, Brain, ExternalLink, Check, User, ClipboardList, Activity,
  Stethoscope, HeartPulse, ClipboardCheck, Scale, Smile, Car, HeartHandshake, CheckCircle2,
  ChevronDown, ChevronLeft, ListChecks, Save, FileSignature, Pill, Cigarette, FileText,
} from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { PlacementReadOnly, PayerReadOnly } from "@/components/assessment/LeadFactsReadOnly";
import { DIET_TYPES, DIET_REASONS, DIET_EXTRAS, FOOD_TEXTURES, dietNeedsInRateAnswer } from "@/lib/residentDiet";
import { fullAssessmentRestricted } from "@/lib/restrictedPlacement";
import { buildInPersonPayload, inPersonFormFromRow, previouslyEntered, formIsDirty, mayLeaveForLeadCard } from "@/lib/assessmentLeadFacts";
import {
  requiredItemsFor, REVIEW_STEP_NAME, missingRequiredItems, missingRequiredOnStep,
  saveDraft, loadDraft, clearDraft, savedLabel,
} from "@/lib/assessmentDraft";

// Tabs follow the placement intake document flow.
const SECTIONS = [
  "Demographics", "Background", "Mobility & ADLs", "Cognition", "Medical & PCP",
  "Psychiatric", "Conditions", "Substance & Legal", "About Me", "Independence",
  "Care & Transition", "Sign-off",
];
// Step 13 is the Review & Sign-off checklist; the 12 sections above are unchanged.
const REVIEW_STEP = SECTIONS.length;
const STEP_NAMES = [...SECTIONS, REVIEW_STEP_NAME];
const STEP_ICONS = [
  User, ClipboardList, Activity, Brain, Stethoscope, HeartPulse, Pill, Cigarette, Smile, Car, HeartHandshake, FileText, FileSignature,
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
  ["diabetes_insulin", "diabetes_insulin_frequency", "diabetes_self_managed", "diabetes_care_plan", "diet_type", "diet_reason", "food_texture", "diet_extras", "diet_other_text", "diet_store_avoid", "diet_in_rate", "fluid_consistency", "feeding_assistance", "dietary_preferences", "food_allergies", "weight_loss", "weight_loss_details", "history_of_choking", "dialysis", "dialysis_schedule", "dialysis_chair_time", "dialysis_clinic_name", "dialysis_clinic_phone", "dialysis_clinic_address", "dialysis_transport_provider", "dialysis_transport_phone", "wounds_present", "wound_location", "wound_stage", "wound_treatment", "wound_details", "wound_provider", "wound_treatment_frequency", "wound_provider_phone"],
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
  const uid = useId();
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={uid} className="text-sm">{label}</Label>
        <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer select-none min-h-[44px] pl-2">
          <Checkbox className="h-5 w-5" checked={naActive} onCheckedChange={onToggleNA} />N/A
        </label>
      </div>
      {naActive ? (
        <Input id={uid} disabled value="N/A" className="h-12 text-base" />
      ) : multiline ? (
        <Textarea id={uid} value={value} onChange={onChange} rows={rows || 3} placeholder={placeholder} className="text-base" />
      ) : (
        <Input id={uid} type={type} value={value} onChange={onChange} placeholder={placeholder} className="h-12 text-base" />
      )}
    </div>
  );
}

// A text/number/date control gets its label linked with htmlFor/id; a group of
// buttons (chips, Yes/No) is a role="group" named by its label instead.
function Field({ label, children, group }) {
  const uid = useId();
  if (group) {
    return (
      <div className="space-y-2" role="group" aria-labelledby={`${uid}-l`}>
        <Label id={`${uid}-l`} className="text-sm">{label}</Label>{children}
      </div>
    );
  }
  const control = isValidElement(children) ? cloneElement(children, { id: uid }) : children;
  return <div className="space-y-2"><Label htmlFor={uid} className="text-sm">{label}</Label>{control}</div>;
}
// Collapsible sub-card: the header is a real button (keyboard + screen reader).
function SectionCard({ icon: Icon, title, children }) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  return (
    <Card className="rounded-xl shadow-sm">
      <CardHeader className="p-0">
        <button
          type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={bodyId}
          className="flex w-full items-center gap-2 px-4 py-3.5 min-h-[48px] text-left"
        >
          <CardTitle className="text-base font-semibold flex items-center gap-2 flex-1">
            {Icon && <Icon className="w-5 h-5 text-primary" aria-hidden="true" />}{title}
          </CardTitle>
          <ChevronDown className={`w-5 h-5 text-muted-foreground transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden="true" />
        </button>
      </CardHeader>
      <CardContent id={bodyId} hidden={!open} className="space-y-5 px-4 pb-5 pt-1">{children}</CardContent>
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
  diet_type: "", diet_reason: "", food_texture: "", diet_extras: [], diet_other_text: "", diet_store_avoid: "", diet_in_rate: "", fluid_consistency: "", feeding_assistance: false, dietary_preferences: "", food_allergies: "",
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

// viewOnly: open the saved assessment to READ it (the placement approval task). Nothing can be typed, no device
// draft is read or written, and there is no Complete button.
export default function InPersonAssessmentForm({ open, onOpenChange, leadId, existing, onSaved, lead, onLaunchSupplemental, viewOnly = false }) {
  const [section, setSection] = useState(0);
  const [oxygenYes, setOxygenYes] = useState(false);
  const [form, setForm] = useState(emptyForm);
  // What the form held when it was last loaded; differs from `form` = unsaved changes.
  const [baseline, setBaseline] = useState(emptyForm);
  // Device-only draft state (see src/lib/assessmentDraft.js for why it is not in the database).
  const [saveState, setSaveState] = useState({ status: "idle", savedAt: null }); // idle | pending | saved | failed
  const [restoredFrom, setRestoredFrom] = useState(null); // savedAt of a restored draft, else null
  const [stepListOpen, setStepListOpen] = useState(false);
  const [, setTick] = useState(0);
  const formRef = useRef(emptyForm);
  const baselineRef = useRef(emptyForm);
  const sectionRef = useRef(0);
  const stepHeadingRef = useRef(null);
  const timerRef = useRef(null);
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
    if (!open) return;
    // fall_history is a boolean column rendered as a Yes/No control.
    const initial = inPersonFormFromRow(existing, emptyForm);
    setBaseline(initial);
    baselineRef.current = initial;
    // A draft saved on this device wins over the database row and brings its step back.
    const draft = viewOnly ? null : loadDraft(leadId);
    if (draft) {
      const restored = { ...initial, ...draft.form };
      // The SSN is never kept in a draft; keep whatever the saved row had.
      if (initial.ssn !== undefined) restored.ssn = initial.ssn;
      const step = Math.min(Math.max(draft.step, 0), REVIEW_STEP);
      setForm(restored); formRef.current = restored;
      setSection(step); sectionRef.current = step;
      setRestoredFrom(formIsDirty(restored, initial) ? draft.savedAt : null);
      setSaveState({ status: "saved", savedAt: draft.savedAt });
    } else {
      setForm(initial); formRef.current = initial;
      setSection(0); sectionRef.current = 0;
      setRestoredFrom(null);
      setSaveState({ status: "idle", savedAt: null });
    }
    // Re-run on a different row / lead / open, not on every refetch of the same row
    // (a refetch must never wipe what is being typed).
  }, [existing?.id, leadId, open]);

  // ---- Device draft: autosave, flush on step change / close, never the database ----
  useEffect(() => { formRef.current = form; }, [form]);
  // Changing step saves the draft (with the NEW step, so reopening lands where you were).
  const prevSectionRef = useRef(0);
  useEffect(() => {
    sectionRef.current = section;
    if (open && prevSectionRef.current !== section) flushDraft();
    prevSectionRef.current = section;
  }, [section]); // eslint-disable-line react-hooks/exhaustive-deps

  const flushDraft = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (viewOnly) return true;
    if (!leadId) return false;
    const dirty = formIsDirty(formRef.current, baselineRef.current);
    if (!dirty && sectionRef.current === 0) { clearDraft(leadId); setSaveState({ status: "idle", savedAt: null }); return true; }
    const r = saveDraft(leadId, { form: formRef.current, step: sectionRef.current });
    setSaveState(r.ok ? { status: "saved", savedAt: r.savedAt } : { status: "failed", savedAt: null });
    return r.ok;
  }, [leadId, viewOnly]);

  // A few seconds after typing stops.
  useEffect(() => {
    if (!open) return undefined;
    if (!formIsDirty(form, baselineRef.current)) return undefined;
    setSaveState((p) => (p.status === "pending" ? p : { status: "pending", savedAt: p.savedAt }));
    timerRef.current = setTimeout(flushDraft, 2500);
    return () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } };
  }, [form, open, flushDraft]);

  // Tab hidden / page closed: keep what is on screen.
  useEffect(() => {
    if (!open) return undefined;
    const onHide = () => { flushDraft(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => { window.removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onHide); };
  }, [open, flushDraft]);

  // "Saved 2 min ago" stays honest.
  useEffect(() => {
    if (!open) return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, [open]);

  // Focus moves to the top of the step on change.
  useEffect(() => { if (open) stepHeadingRef.current?.focus({ preventScroll: false }); }, [section, open]);

  // Every way of closing (X, Escape, overlay, "Save draft & close") keeps the draft.
  const closeWithDraft = () => { flushDraft(); onOpenChange(false); };
  const handleOpenChange = (next) => { if (next) onOpenChange(true); else closeWithDraft(); };

  const goToStep = (i) => { flushDraft(); setSection(Math.min(Math.max(i, 0), REVIEW_STEP)); setStepListOpen(false); };
  // Save & Next: save the draft first, then move. Required fields never block this.
  const saveAndNext = () => { flushDraft(); setSection((s) => Math.min(REVIEW_STEP, s + 1)); };
  const goBack = () => { flushDraft(); setSection((s) => Math.max(0, s - 1)); };
  const discardDraft = () => {
    clearDraft(leadId);
    const initial = inPersonFormFromRow(existing, emptyForm);
    setForm(initial); formRef.current = initial;
    setSection(0); sectionRef.current = 0;
    setRestoredFrom(null);
    setSaveState({ status: "idle", savedAt: null });
  };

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
  const oxygenInUse = !!String(form.oxygen_flow_rate ?? "").trim() && String(form.oxygen_flow_rate).trim().toUpperCase() !== "N/A";
  const reqCtx = { prohibited: lead?.screening_result === "prohibited_hold", oxygen: oxygenInUse || oxygenYes };
  const missingItems = missingRequiredItems(form, reqCtx);
  const missingKeys = missingItems.map((it) => it.key);
  const weightMissing = missingKeys.includes("weight_lbs");
  const fallMissing = missingKeys.includes("fall_history");
  const elopementMissing = missingKeys.includes("elopement_risk");
  const oxygenMissing = missingKeys.includes("oxygen_flow_rate");
  const missingTabs = missingItems.map((it) => it.stepName);
  const allRequiredFilled = missingTabs.length === 0;
  const stepMissing = missingRequiredOnStep(form, section, reqCtx);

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
      const leadPatch = { status: "decision", last_activity_at: now };
      // Prohibited condition: the approver approved a specific rate. A new or changed rate (or any change after
      // approval) must be approved again.
      if (lead?.screening_result === "prohibited_hold" && lead?.approval_status === "approved") {
        leadPatch.approval_status = null;
      }
      // Bedridden or oxygen: the lead is restricted and must be approved before it can be placed. A lead already
      // marked prohibited keeps that result; an earlier approval no longer covers a newly found condition.
      if (fullAssessmentRestricted(data) && lead?.screening_result !== "prohibited_hold" && lead?.screening_result !== "restricted_flagged") {
        leadPatch.screening_result = "restricted_flagged";
        if (lead?.approval_status === "approved") leadPatch.approval_status = null;
      }
      await base44.entities.Lead.update(leadId, leadPatch);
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
      clearDraft(leadId); // the device draft is done: the assessment is saved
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
      <Input type={type} value={form[field]} onChange={f(field)} placeholder={placeholder} className="h-12 text-base" />
    </Field>
  );
  // Tappable option chips for short fixed-choice answers (replaces dropdowns).
  const Chips = ({ label, field, options, hint }) => (
    <Field label={label} group>
      <div className="flex flex-wrap gap-2">
        {options.map(opt => {
          const [o, shown] = Array.isArray(opt) ? opt : [opt, opt];
          const selected = form[field] === o;
          return (
            <button
              key={o} type="button" onClick={() => fs(field)(selected ? "" : o)} aria-pressed={selected}
              className={`px-4 min-h-[44px] rounded-full border text-sm transition-colors ${selected ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-foreground hover:border-primary"}`}
            >
              {shown}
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
      <Field label={label} group>
        <div className="flex w-full sm:inline-flex sm:w-auto rounded-lg border border-border overflow-hidden">
          {["Yes", "No"].map((v) => {
            const sel = current === v;
            const onCls = v === "Yes" ? "bg-emerald-600 text-white" : "bg-slate-600 text-white";
            return (
              <button
                key={v} type="button" onClick={() => choose(v)} aria-pressed={sel}
                className={`flex-1 sm:flex-none px-8 min-h-[44px] text-sm font-medium transition-colors ${sel ? onCls : "bg-background text-foreground hover:bg-muted"}`}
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

  const StepIcon = STEP_ICONS[section] || ClipboardList;
  const answeredLabel = `${progressPct}% answered`;
  const statusText =
    saveState.status === "pending" ? "Saving..."
    : saveState.status === "saved" ? savedLabel(saveState.savedAt)
    : saveState.status === "failed" ? "Could not save on this device"
    : "";

  // One list used by the phone sheet and the desktop rail.
  const stepList = (
    <nav aria-label="Assessment steps">
      <ol className="space-y-1">
        {STEP_NAMES.map((name, i) => {
          const Icon = STEP_ICONS[i];
          const isReview = i === REVIEW_STEP;
          const needs = !isReview && missingTabs.includes(name);
          const done = !isReview && !needs && tabComplete(i);
          return (
            <li key={name}>
              <button
                type="button" onClick={() => goToStep(i)} aria-current={i === section ? "step" : undefined}
                className={`w-full flex items-center gap-3 rounded-lg px-3 min-h-[48px] text-left text-sm transition-colors ${i === section ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
              >
                <span className="w-6 text-xs tabular-nums opacity-70">{i + 1}</span>
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">{name}</span>
                {done && <Check className="w-4 h-4 text-emerald-500" aria-label="complete" />}
                {needs && <span className="text-red-500" aria-label="required field missing">●</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl md:max-w-5xl flex flex-col gap-0 p-0 overflow-hidden h-[100dvh] max-h-[100dvh] sm:h-[92vh] sm:max-h-[92vh]">
        <DialogHeader className="px-4 pt-4 pb-3 pr-12 shrink-0 space-y-2 border-b border-border">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="text-lg">{viewOnly ? "Full Assessment (view only)" : "Full Assessment"}</DialogTitle>
            <Button type="button" variant="outline" size="sm" className="min-h-[44px] gap-1.5" onClick={closeWithDraft}>
              {viewOnly ? "Close" : <><Save className="w-4 h-4" aria-hidden="true" />Save draft &amp; close</>}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{residentName}{age != null ? ` · ${age} yrs` : ""}</p>
          {/* Step header: tap to open the full step list on phones */}
          <button
            type="button" onClick={() => setStepListOpen(true)}
            className="md:hidden flex w-full items-center gap-2 rounded-lg border border-border px-3 min-h-[48px] text-left"
            aria-label={`Step ${section + 1} of ${STEP_NAMES.length}, ${STEP_NAMES[section]}. Open step list`}
          >
            <ListChecks className="w-5 h-5 text-primary" aria-hidden="true" />
            <span className="flex-1 text-sm font-medium">Step {section + 1} of {STEP_NAMES.length} - {STEP_NAMES[section]}</span>
            <ChevronDown className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
          </button>
          <p className="hidden md:block text-sm font-medium">Step {section + 1} of {STEP_NAMES.length} - {STEP_NAMES[section]}</p>
          <div className="flex items-center gap-2">
            <div className="h-2 flex-1 rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct} aria-label="Assessment answered">
              <div className="h-full bg-primary transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">{answeredLabel}</span>
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {viewOnly ? "View only. Use Next and Back, or the step list, to read every step." : <>{statusText ? `${statusText} - ` : ""}Drafts stay on this phone/browser only. Nothing reaches the CRM until you complete the assessment.</>}
          </p>
          {under60 && (
            <Badge className="bg-amber-100 text-amber-800 border-0 gap-1 w-fit">
              <AlertTriangle className="w-3 h-3" />Under 60 — DSS-determined compatible needs required; flag for review
            </Badge>
          )}
        </DialogHeader>

        <Sheet open={stepListOpen} onOpenChange={setStepListOpen}>
          <SheetContent side="bottom" className="md:hidden max-h-[80dvh] overflow-y-auto rounded-t-2xl">
            <SheetHeader><SheetTitle>Steps</SheetTitle></SheetHeader>
            <div className="mt-3">{stepList}</div>
          </SheetContent>
        </Sheet>

        <div className="flex flex-1 min-h-0">
          <aside className="hidden md:block w-60 shrink-0 border-r border-border overflow-y-auto p-3 bg-background">{stepList}</aside>
          <div className="flex-1 min-w-0 overflow-y-auto px-4 py-4 space-y-5 bg-muted/20">
          <h2 ref={stepHeadingRef} tabIndex={-1} className="text-xl font-semibold flex items-center gap-2 outline-none">
            <StepIcon className="w-5 h-5 text-primary" aria-hidden="true" />{STEP_NAMES[section]}
          </h2>
          {/* View only: every input, choice and button in the step is disabled by the fieldset. */}
          <fieldset disabled={viewOnly} className="space-y-5 min-w-0 border-0 p-0 m-0">
          {restoredFrom && (
            <div role="status" className="rounded-lg border border-sky-200 bg-sky-50 text-sky-900 px-3 py-2.5 text-sm flex flex-wrap items-center gap-2">
              <span className="flex-1">Restored your draft from this device ({savedLabel(restoredFrom).replace("Saved ", "saved ")}). SSN is never kept in a draft, so re-enter it if needed.</span>
              <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={discardDraft}>Discard draft</Button>
            </div>
          )}
          {!viewOnly && stepMissing.length > 0 && (
            <div role="status" className="rounded-lg border border-red-200 bg-red-50 text-red-800 px-3 py-2.5 text-sm">
              {stepMissing.map((it) => it.message).join(". ")}. You can keep going; it only blocks completing.
            </div>
          )}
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
              <SectionCard icon={User} title="Body & identity">
                <div>
                  <Field label="Weight (lbs) *"><Input type="number" inputMode="decimal" value={form.weight_lbs} onChange={f("weight_lbs")} className="h-12 text-base" /></Field>
                  {weightMissing && <p className="text-xs text-red-600 mt-1">Required</p>}
                </div>
                {T({ label: "Height", field: "height", placeholder: "e.g. 5'6\"" })}
                {Plain({ label: "SSN", field: "ssn" })}
                {T({ label: "Religious preference", field: "religious_preference" })}
                {T({ label: "Primary language", field: "primary_language" })}
                {Toggle({ label: "Interpreter needed", field: "interpreter_needed", bool: true })}
              </SectionCard>
              <SectionCard icon={ClipboardCheck} title="Code status & hospital">
                {T({ label: "Responsible hospital", field: "responsible_hospital" })}
                {Toggle({ label: "APS involvement", field: "aps_involvement" })}
                {Chips({ label: "DNR status", field: "dnr_status", options: ["Full Code", "DNR", "DNR/DNI", "POLST on file", "Unknown"] })}
                {Toggle({ label: "DNR form on file", field: "dnr_form_on_file" })}
              </SectionCard>
              <SectionCard icon={HeartHandshake} title="Payee">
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
                {Chips({ label: "Ambulatory status *", field: "ambulatory_status", options: ["Independent", "With assistance", "Non-ambulatory", "Bedridden"] })}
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
            <>
            <SectionCard icon={Pill} title="Diagnoses & medications">
              {T({ label: "Current diagnoses", field: "current_diagnoses", multiline: true })}
              {T({ label: "Medications list", field: "medications_list", multiline: true })}
              {T({ label: "Allergies", field: "medical_allergies" })}
            </SectionCard>
            <SectionCard icon={Stethoscope} title="Physician & appointments">
              {T({ label: "Physician name", field: "physician_name" })}
              {Plain({ label: "Physician phone", field: "physician_phone" })}
              {T({ label: "PCP established duration", field: "pcp_established_duration" })}
              {T({ label: "Next appointment details", field: "next_appointment_details" })}
              {Toggle({ label: "CHCA referral", field: "chca_referral" })}
              {T({ label: "Other providers", field: "other_providers", multiline: true })}
              {T({ label: "Other upcoming appointments", field: "other_upcoming_appointments", multiline: true })}
            </SectionCard>
            </>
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
              </SectionCard>
              <SectionCard icon={Stethoscope} title="Providers & appointments">
                {Toggle({ label: "Linked to mental-health agency", field: "mental_health_agency_linked" })}
                {showMHAgency && T({ label: "Mental-health agency name", field: "mental_health_agency_name" })}
                {T({ label: "Psychiatrist name", field: "psychiatrist_name" })}
                {Plain({ label: "Psychiatrist phone", field: "psychiatrist_phone" })}
                {T({ label: "Case manager", field: "case_manager_name" })}
                {Plain({ label: "Case manager phone", field: "case_manager_phone" })}
                {T({ label: "Next psych appointment", field: "psych_next_appointment" })}
              </SectionCard>
              <SectionCard icon={AlertTriangle} title="Mood & elopement">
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
                {Chips({ label: "Diet type", field: "diet_type", options: DIET_TYPES })}
                {Chips({ label: "Why this diet", field: "diet_reason", options: DIET_REASONS, hint: "Doctor ordered is part of care. Religious or personal choice may be an optional paid service." })}
                {Chips({ label: "Food texture", field: "food_texture", options: FOOD_TEXTURES })}
                <Field label="Also (pick any)" group>
                  <div className="flex flex-wrap gap-4">
                    {DIET_EXTRAS.map(([v, l]) => (
                      <label key={v} className="flex items-center gap-2 text-sm min-h-[44px]">
                        <input type="checkbox" checked={(form.diet_extras || []).includes(v)}
                          onChange={(e) => fs("diet_extras")(e.target.checked ? [...(form.diet_extras || []), v] : (form.diet_extras || []).filter((x) => x !== v))} />
                        {l}
                      </label>
                    ))}
                  </div>
                </Field>
                {(form.diet_extras || []).includes("other") && T({ label: "Other diet: what is it?", field: "diet_other_text" })}
                {T({ label: "Won't eat food from this store (optional)", field: "diet_store_avoid", placeholder: "e.g. Walmart" })}
                {dietNeedsInRateAnswer(form) && Chips({ label: "Is the special diet included in their rate?", field: "diet_in_rate", options: [["yes", "Yes"], ["no", "No"]], hint: "Yes means no separate diet fee. No means the diet fee rules apply once they are set. This only records the answer." })}
                {Chips({ label: "Fluid consistency", field: "fluid_consistency", options: ["Thin", "Nectar thick", "Honey thick", "Pudding thick"] })}
                {Toggle({ label: "Feeding assistance", field: "feeding_assistance", bool: true })}
                {T({ label: "Food or religious agreements made at admission (the home sees this at move-in)", field: "dietary_preferences" })}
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
              <Field label="Oxygen *" group>
                <div className="flex flex-wrap gap-2">
                  {[["no", "No oxygen"], ["yes", "Uses oxygen"]].map(([v, shown]) => {
                    const sel = v === "no" ? form.oxygen_flow_rate === "N/A" : (oxygenYes || showOxygen);
                    return (
                      <button key={v} type="button" aria-pressed={sel}
                        onClick={() => {
                          if (v === "no") { setOxygenYes(false); fs("oxygen_flow_rate")("N/A"); }
                          else { setOxygenYes(true); if (form.oxygen_flow_rate === "N/A") fs("oxygen_flow_rate")(""); }
                        }}
                        className={`px-4 min-h-[44px] rounded-full border text-sm transition-colors ${sel ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-foreground hover:border-primary"}`}>
                        {shown}
                      </button>
                    );
                  })}
                </div>
                {oxygenMissing && <p className="text-xs text-red-600 mt-1">Required: choose No oxygen, or enter the flow rate</p>}
              </Field>
              {(oxygenYes || showOxygen) && Plain({ label: "Oxygen flow rate", field: "oxygen_flow_rate", placeholder: "e.g. 2 L/min" })}
              {showOxygen && Toggle({ label: "Oxygen self-managed", field: "oxygen_self_managed" })}
              {showOxygen && T({ label: "Oxygen company", field: "oxygen_company" })}
              {showOxygen && Plain({ label: "Oxygen company phone", field: "oxygen_company_phone" })}
              {(oxygenYes || showOxygen) && Chips({ label: "Cognitive ability (needed because oxygen is used) *", field: "cognitive_status", options: ["Independent", "Mild impairment", "Moderate impairment", "Severe impairment"], hint: "Can they safely manage their own oxygen? Same answer as the Psychiatric step." })}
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
                <Field label="Primary payer (from lead card)" group>
                  <PayerReadOnly lead={lead} payerAliases={payerAliases} leadId={leadId} onNavigate={leaveForLeadCard} />
                </Field>
                {Chips({ label: "Payer type confirmed", field: "payer_type_confirmed", options: PAYER_OPTIONS })}
                {T({ label: "Insurance ID", field: "insurance_id" })}
                {T({ label: "Auth number", field: "auth_number" })}
                {Plain({ label: "Auth start", field: "auth_start_date", type: "date" })}
                {Plain({ label: "Auth end", field: "auth_end_date", type: "date" })}
                {Plain({ label: reqCtx.prohibited ? "Proposed monthly rate ($) *" : "Agreed monthly rate ($)", field: "placement_rate_agreed", type: "number" })}
              </SectionCard>
            </>
          )}

          {/* 13) Review & Sign-off */}
          {section === REVIEW_STEP && (
            <SectionCard icon={ListChecks} title="Required before completing">
              <ul className="space-y-2">
                {requiredItemsFor(reqCtx).map((it) => {
                  const missing = missingKeys.includes(it.key);
                  return (
                    <li key={it.key} className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 min-h-[56px]">
                      {missing
                        ? <span className="text-red-500" aria-hidden="true">●</span>
                        : <Check className="w-4 h-4 text-emerald-500" aria-hidden="true" />}
                      <div className="flex-1 text-sm">
                        <div className="font-medium">{it.label}</div>
                        <div className="text-muted-foreground text-xs">{missing ? `Missing - on ${it.stepName}` : "Done"}</div>
                      </div>
                      {missing && (
                        <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => goToStep(it.step)}>
                          Go to {it.stepName}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-sm text-muted-foreground">
                {allRequiredFilled
                  ? "All required items are filled. Completing saves the assessment to the CRM and moves the lead to Decision."
                  : "Fill the missing items to turn on Complete assessment."}
              </p>
            </SectionCard>
          )}
          </fieldset>
          </div>
        </div>

        <DialogFooter className="px-4 py-3 border-t border-border bg-background shrink-0 sticky bottom-0">
          <div className="flex w-full items-center gap-2">
            <Button type="button" variant="outline" className="min-h-[48px] min-w-[48px] gap-1" onClick={goBack} disabled={section === 0}>
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />Back
            </Button>
            {viewOnly ? (
              section < REVIEW_STEP - 1 ? (
                <Button type="button" className="flex-1 min-h-[48px] text-base" onClick={saveAndNext}>Next</Button>
              ) : (
                <Button type="button" className="flex-1 min-h-[48px] text-base" onClick={closeWithDraft}>Close</Button>
              )
            ) : section < REVIEW_STEP ? (
              <Button type="button" className="flex-1 min-h-[48px] text-base" onClick={saveAndNext}>
                {section === REVIEW_STEP - 1 ? "Review" : "Save & Next"}
              </Button>
            ) : (
              <Button
                type="button" className="flex-1 min-h-[48px] text-base"
                onClick={() => mutation.mutate(form)}
                disabled={mutation.isPending || !allRequiredFilled}
              >
                {mutation.isPending ? "Saving..." : "Complete assessment"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
