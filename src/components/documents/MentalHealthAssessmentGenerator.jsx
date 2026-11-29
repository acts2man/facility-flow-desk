import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Activity, Camera } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import SignedImage from "@/components/ui/SignedImage";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

export default function MentalHealthAssessmentGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    full_name:"", date_of_birth:"", age:"", gender:null, assessment_date:"", assessed_by:"", primary_contact:"",
    has_capacity_to_sign:null, has_poa_dpoa_conservator:"", pathway_to_conserved:null, poa_type:[],
    primary_mh_diagnosis:"", secondary_diagnoses:"", mh_cause:"", diagnosis_date:"", diagnosed_by:"",
    hospitalizations_history:"", history_of_homelessness:null, homelessness_explanation:"",
    rcfe_last_12_months:null, rcfe_times:"", rcfe_leave_reason:"",
    current_medications:"", medication_compliance:null, compliance_explanation:"",
    has_refused_meds:null, med_refusal_circumstances:"", last_psych_appointment:"", last_appointment_reason:"",
    aggression_types:[], awol_elopement_attempts:null, awol_explanation:"", last_awol_date:"",
    redirectable_when_escalated:null, redirection_explanation:"",
    mh_episode_behavior:"", self_harm_suicidal_ideation:null, self_harm_explanation:"",
    incident_involved_police:null, incident_cause:"",
    resulted_in_5150:null, hold_duration:"", hold_location:"", hospital_release_time_ago:"", deescalation_method:"",
    history_of_drug_use:null, drug_use_explanation:"", drug_type:"", last_drug_use:"",
    substance_treatment_program:null, treatment_explanation:"",
    smokes_cigarettes:null, packs_per_day:"", who_buys_cigarettes:"",
    drinks_alcohol:null, alcohol_frequency:"", alcohol_buyer:"",
    cannabis_doctors_order:null, cannabis_medical:null,
    has_diabetes:null, incontinence_types:[],
    sleeps_through_night:null, sleep_issues:"", typical_daily_routine:"",
    needs_staff_reassurance:null, able_to_follow_instructions:null, on_sleep_aids:null, sleep_aids_details:"",
    needy_or_demanding:null, social_behavior:[], participates_in_activities:null, responds_well_to_staff:null,
    family_contact_name:"", family_relationship:"", family_involvement_level:null,
    family_supportive:null, family_support_explanation:"", family_update_frequency:null,
    appropriate_for_rcfe_mh:null, suggested_supervision_level:"", special_considerations:"", assessor_signature:"",
    photo_url:"", photo_date_taken:"", photo_submitted_by:"",
    psychiatric_interventions:"", client_insight:null, insight_behaviors_risks:"",
    demonstrated_psychosis:null, psychosis_symptoms:"",
    behavioral_redirection_frequency:null, known_triggers:"", coping_mechanisms:"",
    follows_treatment_plan:null, treatment_plan_details:"",
    ...init,
  });
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const set = (field, val) => setF(p => ({ ...p, [field]: val }));
  const toggleCheck = (field, val) => setF(p => ({
    ...p, [field]: p[field].includes(val) ? p[field].filter(x => x !== val) : [...p[field], val]
  }));

  const handlePhotoUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setIsUploadingPhoto(true);
    const ext = (file.name || "file").split(".").pop();
    const path = `assessments/${Date.now()}-0.${ext}`;
    const { error } = await supabase.storage.from(BUCKETS.RESIDENT_DOCUMENTS).upload(path, file, { upsert: false });
    if (error) throw new Error(error.message);
    const file_url = supabase.storage.from(BUCKETS.RESIDENT_DOCUMENTS).getPublicUrl(path).data.publicUrl;
    set("photo_url", file_url);
    setIsUploadingPhoto(false);
  };

  const generateContent = () => `MENTAL HEALTH ASSESSMENT
════════════════════════════════════════════

SECTION 1: CLIENT IDENTIFICATION
Full Name: ${f.full_name || "[Not Provided]"}
DOB: ${f.date_of_birth || "[Not Provided]"} | Age: ${f.age || "[Not Provided]"} | Gender: ${f.gender || "[Not Answered]"}
Assessment Date: ${f.assessment_date || "[Not Provided]"}
Assessed By: ${f.assessed_by || "[Not Provided]"}
Capacity to Sign: ${ans(f.has_capacity_to_sign)}${f.has_capacity_to_sign === false ? `\n  POA/DPOA/Conservator: ${f.has_poa_dpoa_conservator || "[Not Provided]"}\n  POA Type: ${f.poa_type.length ? f.poa_type.join(", ") : "N/A"}\n  Pathway to Conserved: ${ans(f.pathway_to_conserved)}` : ""}

SECTION 2: MENTAL HEALTH HISTORY
Primary Diagnosis: ${f.primary_mh_diagnosis || "[Not Provided]"}
Secondary Diagnoses: ${f.secondary_diagnoses || "[Not Provided]"}
Cause: ${f.mh_cause || "[Not Provided]"}
Hospitalization History: ${f.hospitalizations_history || "[Not Provided]"}
History of Homelessness: ${ans(f.history_of_homelessness)}${f.history_of_homelessness === true ? `\n  Details: ${f.homelessness_explanation}` : ""}
RCFE in Last 12 Months: ${ans(f.rcfe_last_12_months)}${f.rcfe_last_12_months === true ? `\n  Times: ${f.rcfe_times}\n  Reason for Leaving: ${f.rcfe_leave_reason}` : ""}

SECTION 3: MEDICATION HISTORY & COMPLIANCE
Current Medications: ${f.current_medications || "[Not Provided]"}
Compliance: ${f.medication_compliance || "[Not Answered]"}${f.compliance_explanation ? `\n  Explanation: ${f.compliance_explanation}` : ""}
Has Refused Medications: ${ans(f.has_refused_meds)}${f.has_refused_meds === true ? `\n  Circumstances: ${f.med_refusal_circumstances}` : ""}
Last Psych Appointment: ${f.last_psych_appointment || "[Not Provided]"} — ${f.last_appointment_reason || "[Not Provided]"}

SECTION 4: BEHAVIORAL SYMPTOMS & RISK
Aggression: ${f.aggression_types.length ? f.aggression_types.join(", ") : "None reported"}
AWOL/Elopement Attempts: ${ans(f.awol_elopement_attempts)}${f.awol_elopement_attempts === true ? `\n  Explanation: ${f.awol_explanation}\n  Last Incident: ${f.last_awol_date}` : ""}
Redirectable When Escalated: ${ans(f.redirectable_when_escalated)}
MH Episode Behaviors: ${f.mh_episode_behavior || "[Not Provided]"}
Self-Harm/Suicidal Ideation: ${ans(f.self_harm_suicidal_ideation)}${f.self_harm_suicidal_ideation === true ? `\n  Explanation: ${f.self_harm_explanation}` : ""}
Involved Police: ${ans(f.incident_involved_police)}${f.incident_involved_police === true ? `\n  Cause: ${f.incident_cause}` : ""}
Resulted in 5150: ${ans(f.resulted_in_5150)}${f.resulted_in_5150 === true ? `\n  Duration: ${f.hold_duration}\n  Location: ${f.hold_location}` : f.resulted_in_5150 === false ? `\n  De-escalation Method: ${f.deescalation_method}` : ""}

SECTION 5: SUBSTANCE USE HISTORY
Drug Use History: ${ans(f.history_of_drug_use)}${f.history_of_drug_use === true ? `\n  Type: ${f.drug_type}\n  Last Use: ${f.last_drug_use}` : ""}
Substance Treatment Program: ${ans(f.substance_treatment_program)}
Smokes Cigarettes: ${ans(f.smokes_cigarettes)}${f.smokes_cigarettes === true ? `\n  Packs/Day: ${f.packs_per_day}\n  Buyer: ${f.who_buys_cigarettes}` : ""}
Drinks Alcohol: ${ans(f.drinks_alcohol)}${f.drinks_alcohol === true ? `\n  Frequency: ${f.alcohol_frequency}\n  Buyer: ${f.alcohol_buyer}` : ""}
Cannabis (Doctor's Order): ${ans(f.cannabis_doctors_order)}

SECTION 6: PHYSICAL & MEDICAL
Diabetes: ${ans(f.has_diabetes)}
Incontinence: ${f.incontinence_types.length ? f.incontinence_types.join(", ") : "[Not Answered]"}

SECTION 7: SLEEP & DAILY FUNCTIONING
Sleeps Through Night: ${ans(f.sleeps_through_night)}${f.sleeps_through_night === false ? `\n  Issues: ${f.sleep_issues}` : ""}
Daily Routine: ${f.typical_daily_routine || "[Not Provided]"}
Needs Staff Reassurance: ${ans(f.needs_staff_reassurance)}
Able to Follow Instructions: ${ans(f.able_to_follow_instructions)}
On Sleep Aids: ${ans(f.on_sleep_aids)}${f.on_sleep_aids === true ? `\n  Details: ${f.sleep_aids_details}` : ""}

SECTION 8: SOCIAL AND EMOTIONAL NEEDS
Needy/Demanding: ${ans(f.needy_or_demanding)}
Social Behavior: ${f.social_behavior.length ? f.social_behavior.join(", ") : "[Not Answered]"}
Participates in Activities: ${ans(f.participates_in_activities)}
Responds Well to Staff: ${ans(f.responds_well_to_staff)}

SECTION 9: FAMILY INVOLVEMENT
Contact: ${f.family_contact_name || "[Not Provided]"} (${f.family_relationship || "Unknown"})
Involvement: ${f.family_involvement_level || "[Not Answered]"}
Supportive: ${ans(f.family_supportive)}
Update Frequency: ${f.family_update_frequency || "[Not Answered]"}

SECTION 10: ASSESSMENT SUMMARY
Appropriate for RCFE: ${ans(f.appropriate_for_rcfe_mh)}
Supervision Level: ${f.suggested_supervision_level || "[Not Provided]"}
Special Considerations: ${f.special_considerations || "[Not Provided]"}
Assessor Signature: ${f.assessor_signature || "[Not Signed]"}

SECTION 12: ADDITIONAL MENTAL HEALTH ASSESSMENT
Psychiatric Interventions: ${f.psychiatric_interventions || "[Not Provided]"}
Client Insight: ${f.client_insight || "[Not Answered]"}${f.client_insight && f.client_insight !== "Aware" ? `\n  Insight Risks: ${f.insight_behaviors_risks}` : ""}
Demonstrated Psychosis: ${ans(f.demonstrated_psychosis)}${f.demonstrated_psychosis === true ? `\n  Symptoms: ${f.psychosis_symptoms}` : ""}
Redirection Frequency: ${f.behavioral_redirection_frequency || "[Not Answered]"}
Known Triggers: ${f.known_triggers || "[Not Provided]"}
Coping Mechanisms: ${f.coping_mechanisms || "[Not Provided]"}
Follows Treatment Plan: ${ans(f.follows_treatment_plan)}${f.follows_treatment_plan === true ? `\n  Details: ${f.treatment_plan_details}` : ""}

SECTION 11: PHOTO DOCUMENTATION
Photo: ${f.photo_url ? "Uploaded" : "[Not Provided]"}
Date: ${f.photo_date_taken || "[Not Provided]"} | By: ${f.photo_submitted_by || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `MH Assessment - ${f.full_name || "New"}`, "mental_health", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-pink-600 to-rose-700" icon={Activity} iconBg="bg-pink-500"
        title="Mental Health Assessment" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <ImportantNotice color="red">IMPORTANT: If the hospital or SNF does not have answers to any of the following questions, you are responsible for contacting the previous facility, family, placement agent, or last known provider to gather the information. NOTE: If answered 'Yes' or 'No', please provide further explanation below.</ImportantNotice>

            <SectionCard number="1" icon={Activity} iconColor="bg-pink-500" title="Client Identification">
              <div className="grid grid-cols-2 gap-4">
                {[["full_name","Full Name"],["date_of_birth","Date of Birth"],["age","Age"],["assessment_date","Assessment Date"],["assessed_by","Assessed By"],["primary_contact","Primary Contact"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1" type={field.includes("date")?"date":"text"} /></div>
                ))}
              </div>
              <div><Label className="text-xs text-gray-600">Gender</Label>
                <div className="flex gap-4 mt-2">{["Male","Female","Other"].map(g => <label key={g} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.gender===g} onChange={() => set("gender",g)} className="accent-pink-600" /><span className="text-sm">{g}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Has Capacity to Sign?</Label><YesNoRadio field="has_capacity_to_sign" value={f.has_capacity_to_sign} onChange={set} /></div>
              {f.has_capacity_to_sign === false && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 space-y-3">
                  <div><Label className="text-xs">POA/DPOA/Conservator</Label><Input value={f.has_poa_dpoa_conservator} onChange={e => set("has_poa_dpoa_conservator",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">POA Type</Label>
                    <div className="flex gap-4 mt-1">{["Medi-Cal","Finance","Both"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.poa_type.includes(t)} onCheckedChange={() => toggleCheck("poa_type",t)} /><span className="text-sm">{t}</span></label>)}</div>
                  </div>
                  <div><Label className="text-xs">Pathway to Conserved?</Label><YesNoRadio field="pathway_to_conserved" value={f.pathway_to_conserved} onChange={set} /></div>
                </div>
              )}
            </SectionCard>

            <SectionCard number="2" iconColor="bg-pink-500" title="Mental Health History">
              <div className="grid grid-cols-2 gap-4">
                {[["primary_mh_diagnosis","Primary MH Diagnosis"],["mh_cause","Cause (drugs, trauma, TBI...)"],["diagnosis_date","Diagnosis Date"],["diagnosed_by","Diagnosed By"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field.includes("date")?"date":"text"} /></div>
                ))}
              </div>
              {[["secondary_diagnoses","Secondary Diagnoses"],["hospitalizations_history","Hospitalization History"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Textarea value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              ))}
              <div><Label className="text-xs text-gray-600">History of Homelessness?</Label><YesNoRadio field="history_of_homelessness" value={f.history_of_homelessness} onChange={set} /></div>
              {f.history_of_homelessness === true && <div><Input placeholder="Explanation..." value={f.homelessness_explanation} onChange={e => set("homelessness_explanation",e.target.value)} className="mt-1 text-sm" /></div>}
              <div><Label className="text-xs text-gray-600">RCFE in Last 12 Months?</Label><YesNoRadio field="rcfe_last_12_months" value={f.rcfe_last_12_months} onChange={set} /></div>
              {f.rcfe_last_12_months === true && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Times</Label><Input value={f.rcfe_times} onChange={e => set("rcfe_times",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Reason for Leaving</Label><Input value={f.rcfe_leave_reason} onChange={e => set("rcfe_leave_reason",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
            </SectionCard>

            <SectionCard number="3" iconColor="bg-pink-500" title="Medication History & Compliance">
              <div><Label className="text-xs text-gray-600">Current Medications</Label><Textarea value={f.current_medications} onChange={e => set("current_medications",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              <div><Label className="text-xs text-gray-600">Compliance</Label>
                <div className="flex gap-4 mt-2">{["Compliant","Non-Compliant"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.medication_compliance===o} onChange={() => set("medication_compliance",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Has Refused Medications?</Label><YesNoRadio field="has_refused_meds" value={f.has_refused_meds} onChange={set} /></div>
              {f.has_refused_meds === true && <div><Textarea placeholder="Circumstances..." value={f.med_refusal_circumstances} onChange={e => set("med_refusal_circumstances",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Last Psych Appointment</Label><Input type="date" value={f.last_psych_appointment} onChange={e => set("last_psych_appointment",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Reason</Label><Input value={f.last_appointment_reason} onChange={e => set("last_appointment_reason",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>

            <SectionCard number="4" iconColor="bg-pink-500" title="Behavioral Symptoms & Risk">
              <div><Label className="text-xs text-gray-600">Aggression Types</Label>
                <div className="flex gap-4 mt-2">{["Verbal","Physical","Property Destruction"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.aggression_types.includes(t)} onCheckedChange={() => toggleCheck("aggression_types",t)} /><span className="text-sm">{t}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">AWOL/Elopement Attempts?</Label><YesNoRadio field="awol_elopement_attempts" value={f.awol_elopement_attempts} onChange={set} /></div>
              {f.awol_elopement_attempts === true && (
                <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Explanation</Label><Input value={f.awol_explanation} onChange={e => set("awol_explanation",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Last Incident Date</Label><Input type="date" value={f.last_awol_date} onChange={e => set("last_awol_date",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">MH Episode Behaviors</Label><Textarea value={f.mh_episode_behavior} onChange={e => set("mh_episode_behavior",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              <div><Label className="text-xs text-gray-600">Self-Harm/Suicidal Ideation?</Label><YesNoRadio field="self_harm_suicidal_ideation" value={f.self_harm_suicidal_ideation} onChange={set} /></div>
              {f.self_harm_suicidal_ideation === true && <div><Textarea placeholder="Explanation..." value={f.self_harm_explanation} onChange={e => set("self_harm_explanation",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div><Label className="text-xs text-gray-600">Involved Police?</Label><YesNoRadio field="incident_involved_police" value={f.incident_involved_police} onChange={set} /></div>
              {f.incident_involved_police === true && <div><Label className="text-xs">Cause</Label><Input value={f.incident_cause} onChange={e => set("incident_cause",e.target.value)} className="mt-1 text-sm" /></div>}
              <div><Label className="text-xs text-gray-600">Resulted in 5150?</Label><YesNoRadio field="resulted_in_5150" value={f.resulted_in_5150} onChange={set} /></div>
              {f.resulted_in_5150 === true && (
                <div className="grid grid-cols-2 gap-3 bg-red-50 border border-red-200 rounded-lg p-3">
                  {[["hold_duration","Hold Duration"],["hold_location","Hold Location"],["hospital_release_time_ago","Time Since Release"]].map(([field,label]) => (
                    <div key={field}><Label className="text-xs">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" /></div>
                  ))}
                </div>
              )}
              {f.resulted_in_5150 === false && <div><Label className="text-xs">De-escalation Method</Label><Input value={f.deescalation_method} onChange={e => set("deescalation_method",e.target.value)} className="mt-1 text-sm" /></div>}
            </SectionCard>

            <SectionCard number="5" iconColor="bg-pink-500" title="Substance Use History">
              <div><Label className="text-xs text-gray-600">History of Drug Use?</Label><YesNoRadio field="history_of_drug_use" value={f.history_of_drug_use} onChange={set} /></div>
              {f.history_of_drug_use === true && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Drug Type</Label><Input value={f.drug_type} onChange={e => set("drug_type",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Last Use</Label><Input value={f.last_drug_use} onChange={e => set("last_drug_use",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Smokes Cigarettes?</Label><YesNoRadio field="smokes_cigarettes" value={f.smokes_cigarettes} onChange={set} /></div>
              {f.smokes_cigarettes === true && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Packs/Day</Label><Input value={f.packs_per_day} onChange={e => set("packs_per_day",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Who Buys</Label><Input value={f.who_buys_cigarettes} onChange={e => set("who_buys_cigarettes",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Drinks Alcohol?</Label><YesNoRadio field="drinks_alcohol" value={f.drinks_alcohol} onChange={set} /></div>
              {f.drinks_alcohol === true && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Frequency</Label><Input value={f.alcohol_frequency} onChange={e => set("alcohol_frequency",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Buyer</Label><Input value={f.alcohol_buyer} onChange={e => set("alcohol_buyer",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Cannabis (Doctor's Order)?</Label><YesNoRadio field="cannabis_doctors_order" value={f.cannabis_doctors_order} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="6" iconColor="bg-pink-500" title="Physical & Medical Conditions">
              <div><Label className="text-xs text-gray-600">Has Diabetes?</Label><YesNoRadio field="has_diabetes" value={f.has_diabetes} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Incontinence</Label>
                <div className="flex gap-4 mt-2">{["Urinary","Bowel","Both","None"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.incontinence_types.includes(t)} onCheckedChange={() => toggleCheck("incontinence_types",t)} /><span className="text-sm">{t}</span></label>)}</div>
              </div>
            </SectionCard>

            <SectionCard number="7" iconColor="bg-pink-500" title="Sleep and Daily Functioning">
              <div><Label className="text-xs text-gray-600">Sleeps Through Night?</Label><YesNoRadio field="sleeps_through_night" value={f.sleeps_through_night} onChange={set} /></div>
              {f.sleeps_through_night === false && <div><Label className="text-xs">Sleep Issues</Label><Textarea value={f.sleep_issues} onChange={e => set("sleep_issues",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div><Label className="text-xs text-gray-600">Typical Daily Routine</Label><Textarea value={f.typical_daily_routine} onChange={e => set("typical_daily_routine",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              <div><Label className="text-xs text-gray-600">Needs Staff Reassurance?</Label><YesNoRadio field="needs_staff_reassurance" value={f.needs_staff_reassurance} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Able to Follow Instructions?</Label><YesNoRadio field="able_to_follow_instructions" value={f.able_to_follow_instructions} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="8" iconColor="bg-pink-500" title="Social and Emotional Needs">
              <div><Label className="text-xs text-gray-600">Needy or Demanding?</Label><YesNoRadio field="needy_or_demanding" value={f.needy_or_demanding} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Social Behavior</Label>
                <div className="flex gap-4 mt-2">{["Withdrawn","Friendly","Talkative"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.social_behavior.includes(t)} onCheckedChange={() => toggleCheck("social_behavior",t)} /><span className="text-sm">{t}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Participates in Activities?</Label><YesNoRadio field="participates_in_activities" value={f.participates_in_activities} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Responds Well to Staff?</Label><YesNoRadio field="responds_well_to_staff" value={f.responds_well_to_staff} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="9" iconColor="bg-pink-500" title="Family Involvement">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Family Contact Name</Label><Input value={f.family_contact_name} onChange={e => set("family_contact_name",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Relationship</Label><Input value={f.family_relationship} onChange={e => set("family_relationship",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <div><Label className="text-xs text-gray-600">Involvement Level</Label>
                <div className="flex gap-4 mt-2">{["Daily","Weekly","Monthly","Rarely"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.family_involvement_level===o} onChange={() => set("family_involvement_level",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Family Supportive?</Label><YesNoRadio field="family_supportive" value={f.family_supportive} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="10" iconColor="bg-pink-500" title="Assessment Summary">
              <div><Label className="text-xs text-gray-600">Appropriate for RCFE?</Label><YesNoRadio field="appropriate_for_rcfe_mh" value={f.appropriate_for_rcfe_mh} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Suggested Supervision Level</Label><Input value={f.suggested_supervision_level} onChange={e => set("suggested_supervision_level",e.target.value)} className="mt-1 text-sm" /></div>
              <div><Label className="text-xs text-gray-600">Special Considerations</Label><Textarea value={f.special_considerations} onChange={e => set("special_considerations",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div><Label className="text-xs text-gray-600">Assessor Signature</Label><Input value={f.assessor_signature} onChange={e => set("assessor_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
            </SectionCard>

            <SectionCard number="11" iconColor="bg-pink-500" title="Photo Submission">
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
                {f.photo_url ? (
                  <div className="space-y-3"><SignedImage src={f.photo_url} alt="Client" className="max-w-xs mx-auto rounded-lg shadow-md" /><p className="text-sm text-green-600 font-medium">Photo uploaded</p><label className="cursor-pointer inline-block"><Button variant="outline" size="sm" asChild><span>Change Photo</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} /></label></div>
                ) : (
                  <label className="cursor-pointer block"><Camera className="w-12 h-12 mx-auto text-gray-400 mb-2" /><p className="text-sm text-gray-600 mb-2">Upload client photo</p><Button variant="outline" size="sm" asChild><span>{isUploadingPhoto ? "Uploading..." : "Upload Photo"}</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} disabled={isUploadingPhoto} /></label>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4 mt-3">
                <div><Label className="text-xs">Date Taken</Label><Input type="date" value={f.photo_date_taken} onChange={e => set("photo_date_taken",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs">Submitted By</Label><Input value={f.photo_submitted_by} onChange={e => set("photo_submitted_by",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>

            <SectionCard number="12" iconColor="bg-pink-500" title="Additional Mental Health Assessment">
              <div><Label className="text-xs text-gray-600">Psychiatric Interventions</Label><Textarea value={f.psychiatric_interventions} onChange={e => set("psychiatric_interventions",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              <div><Label className="text-xs text-gray-600">Client Insight</Label>
                <div className="flex gap-4 mt-2">{["Aware","Partial Insight","No Insight"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.client_insight===o} onChange={() => set("client_insight",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              {f.client_insight && f.client_insight !== "Aware" && <div><Label className="text-xs">Insight Risks</Label><Input value={f.insight_behaviors_risks} onChange={e => set("insight_behaviors_risks",e.target.value)} className="mt-1 text-sm" /></div>}
              <div><Label className="text-xs text-gray-600">Demonstrated Psychosis?</Label><YesNoRadio field="demonstrated_psychosis" value={f.demonstrated_psychosis} onChange={set} /></div>
              {f.demonstrated_psychosis === true && <div><Label className="text-xs">Psychosis Symptoms</Label><Textarea value={f.psychosis_symptoms} onChange={e => set("psychosis_symptoms",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div><Label className="text-xs text-gray-600">Redirection Frequency</Label>
                <div className="flex gap-4 mt-2">{["Frequently","Occasionally","Rarely","Never"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.behavioral_redirection_frequency===o} onChange={() => set("behavioral_redirection_frequency",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Known Triggers</Label><Textarea value={f.known_triggers} onChange={e => set("known_triggers",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              <div><Label className="text-xs text-gray-600">Coping Mechanisms</Label><Textarea value={f.coping_mechanisms} onChange={e => set("coping_mechanisms",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              <div><Label className="text-xs text-gray-600">Follows Treatment Plan?</Label><YesNoRadio field="follows_treatment_plan" value={f.follows_treatment_plan} onChange={set} /></div>
              {f.follows_treatment_plan === true && <div><Textarea placeholder="Treatment plan details..." value={f.treatment_plan_details} onChange={e => set("treatment_plan_details",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-pink-50 to-rose-50 border-pink-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Assessment Status</h3>
                <SummaryField label="Client Name" value={f.full_name} />
                <SummaryField label="Assessment Date" value={f.assessment_date} />
                <SummaryField label="Assessed By" value={f.assessed_by} />
                {f.appropriate_for_rcfe_mh !== null && (
                  <div className={`p-3 rounded-lg text-sm font-semibold text-center ${f.appropriate_for_rcfe_mh ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                    {f.appropriate_for_rcfe_mh ? "✓ Appropriate for RCFE" : "✗ Not Appropriate for RCFE"}
                  </div>
                )}
                <Button variant="outline" size="sm" className="w-full text-pink-700 border-pink-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Mental Health Assessment" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}