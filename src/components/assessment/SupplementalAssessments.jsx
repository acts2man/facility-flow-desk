import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { CheckCircle2, Circle, Plus } from "lucide-react";

// ── Dementia ─────────────────────────────────────────────────────────────────
function DementiaForm({ leadId, existing, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const FREQ = ["Never","Sometimes","Often","Always"];
  const [form, setForm] = useState({
    mmse_score: "", dementia_stage: "",
    agitation_frequency: "", aggression_frequency: "", wandering_frequency: "",
    sundowning_frequency: "", hallucinations_frequency: "", delusions_frequency: "",
    sleep_disturbances_frequency: "", appetite_changes_frequency: "", depression_frequency: "",
    anxiety_frequency: "", repetitive_questioning_frequency: "", hiding_hoarding_frequency: "",
    communication_level: "", recognizes_family: false, elopement_risk: false,
    stove_use_risk: false, medication_self_mgmt_risk: false,
    dementia_medications: "", non_pharm_interventions: "", care_plan_recommendations: "",
    ...(existing || {}),
  });

  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));
  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));

  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.DementiaAssessment.update(existing.id, data)
      : base44.entities.DementiaAssessment.create({ ...data, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplemental", leadId] }); toast({ title: "Dementia Assessment saved" }); onClose(); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const BEHAVIORS = ["agitation","aggression","wandering","sundowning","hallucinations","delusions","sleep_disturbances","appetite_changes","depression","anxiety","repetitive_questioning","hiding_hoarding"];
  const BEHAVIOR_LABELS = { agitation:"Agitation",aggression:"Aggression",wandering:"Wandering",sundowning:"Sundowning",hallucinations:"Hallucinations",delusions:"Delusions",sleep_disturbances:"Sleep Disturbances",appetite_changes:"Appetite Changes",depression:"Depression",anxiety:"Anxiety",repetitive_questioning:"Repetitive Questioning",hiding_hoarding:"Hiding/Hoarding" };

  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">MMSE Score (0–30)</Label><Input type="number" min={0} max={30} value={form.mmse_score} onChange={f("mmse_score")} /></div>
        <div className="space-y-1"><Label className="text-xs">Dementia Stage</Label>
          <Select value={form.dementia_stage} onValueChange={fs("dementia_stage")}>
            <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
            <SelectContent>{["Early","Moderate","Late"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs font-semibold text-muted-foreground uppercase">Behavioral Frequency</p>
      <div className="grid grid-cols-2 gap-2">
        {BEHAVIORS.map(b => (
          <div key={b} className="space-y-1">
            <Label className="text-xs">{BEHAVIOR_LABELS[b]}</Label>
            <Select value={form[`${b}_frequency`]} onValueChange={fs(`${b}_frequency`)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>{FREQ.map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ))}
      </div>
      <div className="space-y-1"><Label className="text-xs">Communication Level</Label>
        <Select value={form.communication_level} onValueChange={fs("communication_level")}>
          <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
          <SelectContent>{["Full sentences","Simple phrases","Single words","Non-verbal"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {[["recognizes_family","Recognizes family"],["elopement_risk","Elopement risk"],["stove_use_risk","Stove use risk"],["medication_self_mgmt_risk","Medication self-mgmt risk"]].map(([field,label]) => (
          <div key={field} className="flex items-center gap-2"><Checkbox id={field} checked={!!form[field]} onCheckedChange={fb(field)} /><label htmlFor={field} className="text-sm cursor-pointer">{label}</label></div>
        ))}
      </div>
      <div className="space-y-1"><Label className="text-xs">Dementia Medications</Label><Textarea value={form.dementia_medications} onChange={f("dementia_medications")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Non-Pharm Interventions</Label><Textarea value={form.non_pharm_interventions} onChange={f("non_pharm_interventions")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Care Plan Recommendations</Label><Textarea value={form.care_plan_recommendations} onChange={f("care_plan_recommendations")} rows={3} /></div>
      <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending} className="w-full">{mutation.isPending ? "Saving..." : "Save Dementia Assessment"}</Button>
    </div>
  );
}

// ── Mental Health ─────────────────────────────────────────────────────────────
function MentalHealthForm({ leadId, existing, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const PHQ9 = ["Little interest/pleasure","Feeling down/hopeless","Sleep problems","Tired/little energy","Poor appetite/overeating","Feeling bad about self","Trouble concentrating","Moving slowly/fidgety","Thoughts of self-harm"];
  const GAD7 = ["Feeling nervous/anxious","Not able to stop worrying","Worrying too much","Trouble relaxing","Being restless","Becoming easily annoyed","Feeling afraid something awful might happen"];
  const [form, setForm] = useState({
    psychiatric_diagnoses: "", psychiatric_medications: "", psychiatrist_name: "", psychiatrist_contact: "",
    ...Object.fromEntries([...Array(9)].map((_,i)=>[`phq9_q${i+1}`,0])),
    ...Object.fromEntries([...Array(7)].map((_,i)=>[`gad7_q${i+1}`,0])),
    psych_hospitalization_history: false, self_harm_history: false,
    current_risk_level: "", support_system: "", behavioral_observations: "",
    recommended_interventions: "", referral_needed: false, referral_to: "",
    ...(existing || {}),
  });

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));

  const phq9Total = [1,2,3,4,5,6,7,8,9].reduce((s,i)=>s+(Number(form[`phq9_q${i}`])||0),0);
  const gad7Total = [1,2,3,4,5,6,7].reduce((s,i)=>s+(Number(form[`gad7_q${i}`])||0),0);

  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.MentalHealthAssessment.update(existing.id, { ...data, phq9_total: phq9Total, gad7_total: gad7Total })
      : base44.entities.MentalHealthAssessment.create({ ...data, resident_id: leadId, status: "complete", completed_at: new Date().toISOString(), phq9_total: phq9Total, gad7_total: gad7Total }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplemental", leadId] }); toast({ title: "Mental Health Assessment saved" }); onClose(); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">Psychiatric Diagnoses</Label><Textarea value={form.psychiatric_diagnoses} onChange={f("psychiatric_diagnoses")} rows={2} /></div>
        <div className="space-y-1"><Label className="text-xs">Psychiatric Medications</Label><Textarea value={form.psychiatric_medications} onChange={f("psychiatric_medications")} rows={2} /></div>
      </div>
      <p className="text-xs font-semibold text-muted-foreground uppercase">PHQ-9 Depression Screen <span className="text-primary">Total: {phq9Total}/27</span></p>
      {PHQ9.map((q,i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <span className="text-xs text-foreground flex-1">{i+1}. {q}</span>
          <Select value={String(form[`phq9_q${i+1}`])} onValueChange={(v)=>setForm(p=>({...p,[`phq9_q${i+1}`]:Number(v)}))}>
            <SelectTrigger className="w-24 h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{[0,1,2,3].map(v=><SelectItem key={v} value={String(v)}>{v}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      ))}
      <p className="text-xs font-semibold text-muted-foreground uppercase">GAD-7 Anxiety Screen <span className="text-primary">Total: {gad7Total}/21</span></p>
      {GAD7.map((q,i) => (
        <div key={i} className="flex items-center justify-between gap-4">
          <span className="text-xs text-foreground flex-1">{i+1}. {q}</span>
          <Select value={String(form[`gad7_q${i+1}`])} onValueChange={(v)=>setForm(p=>({...p,[`gad7_q${i+1}`]:Number(v)}))}>
            <SelectTrigger className="w-24 h-7 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{[0,1,2,3].map(v=><SelectItem key={v} value={String(v)}>{v}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">Current Risk Level</Label>
          <Select value={form.current_risk_level} onValueChange={fs("current_risk_level")}>
            <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
            <SelectContent>{["Low","Medium","High"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1"><Label className="text-xs">Support System</Label>
          <Select value={form.support_system} onValueChange={fs("support_system")}>
            <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
            <SelectContent>{["Strong","Limited","Isolated"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <div className="space-y-1"><Label className="text-xs">Behavioral Observations</Label><Textarea value={form.behavioral_observations} onChange={f("behavioral_observations")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Recommended Interventions</Label><Textarea value={form.recommended_interventions} onChange={f("recommended_interventions")} rows={2} /></div>
      <div className="flex items-center gap-2"><Checkbox id="referral_needed" checked={!!form.referral_needed} onCheckedChange={fb("referral_needed")} /><label htmlFor="referral_needed" className="text-sm">Referral needed</label></div>
      {form.referral_needed && <div className="space-y-1"><Label className="text-xs">Refer To</Label><Input value={form.referral_to} onChange={f("referral_to")} /></div>}
      <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending} className="w-full">{mutation.isPending ? "Saving..." : "Save Mental Health Assessment"}</Button>
    </div>
  );
}

// ── Heavy Care ────────────────────────────────────────────────────────────────
function HeavyCareForm({ leadId, existing, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    total_adl_dependency_score: "", skilled_care_hours_per_day: "", two_person_transfers_required: false,
    wound_care_complexity: "", behavioral_mgmt_hours_per_day: "", equipment_required: "",
    specialized_training_required: false, specialized_training_details: "",
    heavy_care_rate_justification: "", recommended_staffing_ratio: "", physician_order_on_file: false,
    ...(existing || {}),
  });
  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));
  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.HeavyCareAssessment.update(existing.id, data)
      : base44.entities.HeavyCareAssessment.create({ ...data, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplemental", leadId] }); toast({ title: "Heavy Care Assessment saved" }); onClose(); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">ADL Dependency Score (0–24)</Label><Input type="number" value={form.total_adl_dependency_score} onChange={f("total_adl_dependency_score")} /></div>
        <div className="space-y-1"><Label className="text-xs">Skilled Care Hours/Day</Label><Input type="number" value={form.skilled_care_hours_per_day} onChange={f("skilled_care_hours_per_day")} /></div>
      </div>
      <div className="space-y-1"><Label className="text-xs">Wound Care Complexity</Label>
        <Select value={form.wound_care_complexity} onValueChange={fs("wound_care_complexity")}>
          <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
          <SelectContent>{["None","Simple","Complex","Requires RN"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1"><Label className="text-xs">Behavioral Mgmt Hours/Day</Label><Input type="number" value={form.behavioral_mgmt_hours_per_day} onChange={f("behavioral_mgmt_hours_per_day")} /></div>
      <div className="space-y-1"><Label className="text-xs">Equipment Required</Label><Textarea value={form.equipment_required} onChange={f("equipment_required")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Recommended Staffing Ratio</Label><Input value={form.recommended_staffing_ratio} onChange={f("recommended_staffing_ratio")} placeholder="e.g. 1:4" /></div>
      <div className="space-y-1"><Label className="text-xs">Rate Justification Narrative</Label><Textarea value={form.heavy_care_rate_justification} onChange={f("heavy_care_rate_justification")} rows={4} /></div>
      <div className="grid grid-cols-2 gap-2">
        {[["two_person_transfers_required","2-Person Transfers Required"],["specialized_training_required","Specialized Training Required"],["physician_order_on_file","Physician Order On File"]].map(([field,label])=>(
          <div key={field} className="flex items-center gap-2"><Checkbox id={field} checked={!!form[field]} onCheckedChange={fb(field)} /><label htmlFor={field} className="text-sm">{label}</label></div>
        ))}
      </div>
      {form.specialized_training_required && <div className="space-y-1"><Label className="text-xs">Training Details</Label><Textarea value={form.specialized_training_details} onChange={f("specialized_training_details")} rows={2} /></div>}
      <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending} className="w-full">{mutation.isPending ? "Saving..." : "Save Heavy Care Assessment"}</Button>
    </div>
  );
}

// ── Medical ───────────────────────────────────────────────────────────────────
function MedicalForm({ leadId, existing, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    primary_diagnosis:"", secondary_diagnosis:"", tertiary_diagnosis:"", surgical_history:"", hospitalization_history_12mo:"",
    vaccination_flu:false, vaccination_pneumonia:false, vaccination_covid:false, vaccination_tb:false,
    tb_test_result:"", tb_test_date:"", lab_glucose:"", lab_hba1c:"", lab_bmp:"", lab_cbc:"",
    vital_bp:"", vital_pulse:"", vital_temp:"", vital_resp_rate:"", vital_o2_sat:"", vital_weight:"",
    pain_score:"", pain_location:"", pain_frequency:"", skin_assessment_notes:"", current_treatment_orders:"",
    dnr_status:"", physician_certification_date:"", physician_signature:"",
    ...(existing || {}),
  });
  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));
  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.MedicalAssessment.update(existing.id, data)
      : base44.entities.MedicalAssessment.create({ ...data, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplemental", leadId] }); toast({ title: "Medical Assessment saved" }); onClose(); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      <div className="space-y-1"><Label className="text-xs">Primary Diagnosis</Label><Input value={form.primary_diagnosis} onChange={f("primary_diagnosis")} /></div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">Secondary Diagnosis</Label><Input value={form.secondary_diagnosis} onChange={f("secondary_diagnosis")} /></div>
        <div className="space-y-1"><Label className="text-xs">Tertiary Diagnosis</Label><Input value={form.tertiary_diagnosis} onChange={f("tertiary_diagnosis")} /></div>
      </div>
      <div className="space-y-1"><Label className="text-xs">Surgical History</Label><Textarea value={form.surgical_history} onChange={f("surgical_history")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Hospitalizations (12 months)</Label><Textarea value={form.hospitalization_history_12mo} onChange={f("hospitalization_history_12mo")} rows={2} /></div>
      <p className="text-xs font-semibold text-muted-foreground uppercase">Vaccinations</p>
      <div className="grid grid-cols-2 gap-2">
        {[["vaccination_flu","Flu"],["vaccination_pneumonia","Pneumonia"],["vaccination_covid","COVID-19"],["vaccination_tb","TB Test"]].map(([field,label])=>(
          <div key={field} className="flex items-center gap-2"><Checkbox id={field} checked={!!form[field]} onCheckedChange={fb(field)} /><label htmlFor={field} className="text-sm">{label}</label></div>
        ))}
      </div>
      {form.vaccination_tb && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">TB Test Result</Label>
            <Select value={form.tb_test_result} onValueChange={fs("tb_test_result")}>
              <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
              <SelectContent>{["Negative","Positive","Pending"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs">TB Test Date</Label><Input type="date" value={form.tb_test_date} onChange={f("tb_test_date")} /></div>
        </div>
      )}
      <p className="text-xs font-semibold text-muted-foreground uppercase">Vitals</p>
      <div className="grid grid-cols-3 gap-2">
        {[["vital_bp","BP (e.g. 120/80)"],["vital_pulse","Pulse"],["vital_temp","Temp (°F)"],["vital_resp_rate","Resp Rate"],["vital_o2_sat","O2 Sat (%)"],["vital_weight","Weight (lbs)"]].map(([field,label])=>(
          <div key={field} className="space-y-1"><Label className="text-xs">{label}</Label><Input value={form[field]} onChange={f(field)} /></div>
        ))}
      </div>
      <p className="text-xs font-semibold text-muted-foreground uppercase">Labs</p>
      <div className="grid grid-cols-2 gap-3">
        {[["lab_glucose","Glucose"],["lab_hba1c","HbA1c"],["lab_bmp","BMP"],["lab_cbc","CBC"]].map(([field,label])=>(
          <div key={field} className="space-y-1"><Label className="text-xs">{label}</Label><Input value={form[field]} onChange={f(field)} /></div>
        ))}
      </div>
      <div className="space-y-1"><Label className="text-xs">Skin Assessment Notes</Label><Textarea value={form.skin_assessment_notes} onChange={f("skin_assessment_notes")} rows={3} /></div>
      <div className="space-y-1"><Label className="text-xs">DNR Status</Label>
        <Select value={form.dnr_status} onValueChange={fs("dnr_status")}>
          <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
          <SelectContent>{["DNR on file","Full code","POLST on file"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending} className="w-full">{mutation.isPending ? "Saving..." : "Save Medical Assessment"}</Button>
    </div>
  );
}

// ── RCFE Evaluation ───────────────────────────────────────────────────────────
function RCFEForm({ leadId, existing, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    evaluation_date:"", administrator_name:"", administrator_license_number:"",
    ambulatory_status:"", ambulatory_confirmation:false,
    incontinence_management_plan:"", behavioral_management_plan:"", medication_management_plan:"",
    can_meet_medical_needs:false, can_meet_behavioral_needs:false, can_meet_dietary_needs:false,
    can_meet_mobility_needs:false, can_meet_social_needs:false,
    special_conditions:"", administrator_signature:"", signature_date:"",
    ...(existing || {}),
  });
  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));
  const fb = (field) => (checked) => setForm(p => ({ ...p, [field]: checked }));
  const mutation = useMutation({
    mutationFn: (data) => existing
      ? base44.entities.RCFEAssessment.update(existing.id, data)
      : base44.entities.RCFEAssessment.create({ ...data, resident_id: leadId, status: "complete", completed_at: new Date().toISOString() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplemental", leadId] }); toast({ title: "RCFE Evaluation saved" }); onClose(); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">Evaluation Date</Label><Input type="date" value={form.evaluation_date} onChange={f("evaluation_date")} /></div>
        <div className="space-y-1"><Label className="text-xs">Administrator Name</Label><Input value={form.administrator_name} onChange={f("administrator_name")} /></div>
      </div>
      <div className="space-y-1"><Label className="text-xs">License Number</Label><Input value={form.administrator_license_number} onChange={f("administrator_license_number")} /></div>
      <div className="space-y-1"><Label className="text-xs">Ambulatory Status</Label>
        <Select value={form.ambulatory_status} onValueChange={fs("ambulatory_status")}>
          <SelectTrigger><SelectValue placeholder="Select"/></SelectTrigger>
          <SelectContent>{["Ambulatory","Limited ambulatory","Non-ambulatory"].map(v=><SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1"><Label className="text-xs">Incontinence Management Plan</Label><Textarea value={form.incontinence_management_plan} onChange={f("incontinence_management_plan")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Behavioral Management Plan</Label><Textarea value={form.behavioral_management_plan} onChange={f("behavioral_management_plan")} rows={2} /></div>
      <div className="space-y-1"><Label className="text-xs">Medication Management Plan</Label><Textarea value={form.medication_management_plan} onChange={f("medication_management_plan")} rows={2} /></div>
      <p className="text-xs font-semibold text-muted-foreground uppercase">Facility Capability Confirmations</p>
      <div className="space-y-2">
        {[["can_meet_medical_needs","Can meet medical needs"],["can_meet_behavioral_needs","Can meet behavioral needs"],["can_meet_dietary_needs","Can meet dietary needs"],["can_meet_mobility_needs","Can meet mobility needs"],["can_meet_social_needs","Can meet social needs"],["ambulatory_confirmation","Ambulatory status per RCFE regs confirmed"]].map(([field,label])=>(
          <div key={field} className="flex items-center gap-2"><Checkbox id={field} checked={!!form[field]} onCheckedChange={fb(field)} /><label htmlFor={field} className="text-sm">{label}</label></div>
        ))}
      </div>
      <div className="space-y-1"><Label className="text-xs">Special Conditions / Limitations</Label><Textarea value={form.special_conditions} onChange={f("special_conditions")} rows={2} /></div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label className="text-xs">Administrator Signature</Label><Input value={form.administrator_signature} onChange={f("administrator_signature")} /></div>
        <div className="space-y-1"><Label className="text-xs">Signature Date</Label><Input type="date" value={form.signature_date} onChange={f("signature_date")} /></div>
      </div>
      <Button onClick={() => mutation.mutate(form)} disabled={mutation.isPending} className="w-full">{mutation.isPending ? "Saving..." : "Save RCFE Evaluation"}</Button>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────
const SUPP_TYPES = [
  { key: "dementia", label: "Dementia Assessment", entity: "DementiaAssessment", Form: DementiaForm },
  { key: "mental_health", label: "Mental Health", entity: "MentalHealthAssessment", Form: MentalHealthForm },
  { key: "heavy_care", label: "Heavy Care", entity: "HeavyCareAssessment", Form: HeavyCareForm },
  { key: "medical", label: "Medical Assessment", entity: "MedicalAssessment", Form: MedicalForm },
  { key: "rcfe", label: "RCFE Evaluation", entity: "RCFEAssessment", Form: RCFEForm },
];

export default function SupplementalAssessments({ leadId }) {
  const [openKey, setOpenKey] = useState(null);

  const { data: suppData = {} } = useQuery({
    queryKey: ["supplemental", leadId],
    queryFn: async () => {
      const [dementia, mh, hc, med, rcfe] = await Promise.all([
        base44.entities.DementiaAssessment.filter({ resident_id: leadId }),
        base44.entities.MentalHealthAssessment.filter({ resident_id: leadId }),
        base44.entities.HeavyCareAssessment.filter({ resident_id: leadId }),
        base44.entities.MedicalAssessment.filter({ resident_id: leadId }),
        base44.entities.RCFEAssessment.filter({ resident_id: leadId }),
      ]);
      return { dementia: dementia[0], mental_health: mh[0], heavy_care: hc[0], medical: med[0], rcfe: rcfe[0] };
    },
    enabled: !!leadId,
  });

  const activeType = SUPP_TYPES.find(t => t.key === openKey);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">Supplemental Assessments</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {SUPP_TYPES.map(type => {
          const existing = suppData[type.key];
          const done = !!existing;
          return (
            <div key={type.key} className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {done ? <CheckCircle2 className="w-4 h-4 text-emerald-500" /> : <Circle className="w-4 h-4 text-muted-foreground" />}
                <span className={`text-sm ${done ? "text-foreground" : "text-muted-foreground"}`}>{type.label}</span>
              </div>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpenKey(type.key)}>
                {done ? "Edit" : <><Plus className="w-3 h-3 mr-1" />Start</>}
              </Button>
            </div>
          );
        })}
      </CardContent>

      {activeType && (
        <Dialog open={!!openKey} onOpenChange={(v) => !v && setOpenKey(null)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>{activeType.label}</DialogTitle></DialogHeader>
            <activeType.Form leadId={leadId} existing={suppData[activeType.key]} onClose={() => setOpenKey(null)} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setOpenKey(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}