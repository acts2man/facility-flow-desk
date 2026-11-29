import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Brain, Camera, Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import SignedImage from "@/components/ui/SignedImage";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

export default function DementiaAssessmentGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    full_name:"", date_of_birth:"", age:"", gender:null, assessment_date:"", assessed_by:"", primary_contact:"",
    has_capacity_to_sign:null, has_conservator:null, discharge_plan:"", pathway_to_conserved:null,
    conservatorship_appointment_set:null, aps_caseworker_involved:null,
    dementia_type:"", diagnosis_date:"", diagnosed_by:"", progression_observed:"", previous_placements:"", reason_for_leaving_last:"",
    current_medications:"", medication_compliance:null, has_refused_meds:null, med_refusal_explanation:"",
    past_psych_meds_worked:"", meds_negative_effects:"", psych_meds_duration:"", psych_meds_changes_6mo:"", psych_meds_change_reason:"",
    aggression_types:[], aggression_triggers:"", redirectable_when_upset:null, redirection_explanation:"", redirection_techniques:"",
    sundowning:null, sundowning_explanation:"", sundowning_behaviors:"",
    attempted_elopement:null, elopement_frequency:"", last_elopement_incident:"", elopement_method:"",
    elopement_risk_level:null, elopement_times_of_day:"",
    exit_seeking_behaviors:null, exit_seeking_frequency:"", exit_seeking_time:"", exit_seeking_statements:"",
    incontinence_types:[], skin_breakdown:null, skin_breakdown_location:"",
    history_of_falls:null, fall_frequency:"", last_fall_date:"", last_fall_witnessed:null, fall_description:"",
    steady_gait:null, mobility_aid:null, mobility_discharge_plan:"", has_pt_home_health:null,
    sleeps_through_night:null, sleep_explanation:"", night_activity_description:"",
    night_assistance_required:null, night_assistance_explanation:"", daily_routine:"",
    has_sleeping_aids:null, sleeping_aids_details:"", sleeping_aids_discharge_plan:"",
    needy_or_demanding:null, needy_explanation:"", needy_behaviors_description:"",
    social_behavior:[], participates_in_activities:null, activity_explanation:"",
    responds_to_staff:null, staff_explanation:"",
    profession_before_retirement:"", activity_preference:"", crowd_preference:"",
    family_contact_name:"", family_relationship:"", family_involvement_level:null,
    family_supportive:null, family_support_explanation:"",
    family_complain_disruptive:null, family_concerns_description:"",
    additional_family_notes:"", family_expectations:"", family_update_frequency:null,
    appropriate_for_rcfe:null, suggested_supervision_level:"", special_considerations:"", assessor_signature:"",
    photo_url:"", photo_date_taken:"", photo_submitted_by:"",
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

  const generateContent = () => `DEMENTIA HEALTH ASSESSMENT
════════════════════════════════════════════

SECTION 1: CLIENT IDENTIFICATION
Full Name: ${f.full_name || "[Not Provided]"}
Date of Birth: ${f.date_of_birth || "[Not Provided]"}
Age: ${f.age || "[Not Provided]"}
Gender: ${f.gender || "[Not Answered]"}
Assessment Date: ${f.assessment_date || "[Not Provided]"}
Assessed By: ${f.assessed_by || "[Not Provided]"}
Primary Contact: ${f.primary_contact || "[Not Provided]"}
Capacity to Sign: ${ans(f.has_capacity_to_sign)}${f.has_capacity_to_sign === false ? `
  Has Conservator: ${ans(f.has_conservator)}
  Discharge Plan: ${f.discharge_plan || "[Not Provided]"}
  Pathway to Conserved: ${ans(f.pathway_to_conserved)}
  Conservatorship Appointment Set: ${ans(f.conservatorship_appointment_set)}
  APS Caseworker Involved: ${ans(f.aps_caseworker_involved)}` : ""}

SECTION 2: DEMENTIA HISTORY
Dementia Type: ${f.dementia_type || "[Not Provided]"}
Diagnosis Date: ${f.diagnosis_date || "[Not Provided]"}
Diagnosed By: ${f.diagnosed_by || "[Not Provided]"}
Progression Observed: ${f.progression_observed || "[Not Provided]"}
Previous Placements: ${f.previous_placements || "[Not Provided]"}
Reason for Leaving Last Facility: ${f.reason_for_leaving_last || "[Not Provided]"}

SECTION 3: MEDICATION HISTORY & COMPLIANCE
Current Medications: ${f.current_medications || "[Not Provided]"}
Medication Compliance: ${f.medication_compliance || "[Not Answered]"}
Has Refused Medications: ${ans(f.has_refused_meds)}${f.has_refused_meds === false ? `\n  Explanation: ${f.med_refusal_explanation || "[Not Provided]"}` : ""}
Past Psych Meds That Worked: ${f.past_psych_meds_worked || "[Not Provided]"}
Medications with Negative Effects: ${f.meds_negative_effects || "[Not Provided]"}

SECTION 4: BEHAVIORAL SYMPTOMS
Aggression Types: ${f.aggression_types.length ? f.aggression_types.join(", ") : "None reported"}
Aggression Triggers: ${f.aggression_triggers || "[Not Provided]"}
Redirectable When Upset: ${ans(f.redirectable_when_upset)}${f.redirectable_when_upset === false ? `\n  Explanation: ${f.redirection_explanation}` : ""}
Redirection Techniques: ${f.redirection_techniques || "[Not Provided]"}
Sundowning: ${ans(f.sundowning)}${f.sundowning === true ? `\n  Behaviors: ${f.sundowning_behaviors}` : ""}

SECTION 5: ELOPEMENT / AWOL BEHAVIOR
Attempted Elopement: ${ans(f.attempted_elopement)}${f.attempted_elopement === true ? `
  Frequency: ${f.elopement_frequency}
  Last Incident: ${f.last_elopement_incident}
  Method: ${f.elopement_method}
  Risk Level: ${f.elopement_risk_level || "[Not Answered]"}
  Times of Day: ${f.elopement_times_of_day}` : ""}
Exit-Seeking Behaviors: ${ans(f.exit_seeking_behaviors)}${f.exit_seeking_behaviors === true ? `\n  Frequency: ${f.exit_seeking_frequency}\n  Time of Day: ${f.exit_seeking_time}\n  Statements: ${f.exit_seeking_statements}` : ""}

SECTION 6: PHYSICAL CONDITION
Incontinence: ${f.incontinence_types.length ? f.incontinence_types.join(", ") : "[Not Answered]"}
Skin Breakdown: ${ans(f.skin_breakdown)}${f.skin_breakdown === true ? `\n  Location: ${f.skin_breakdown_location}` : ""}
History of Falls: ${ans(f.history_of_falls)}${f.history_of_falls === true ? `\n  Frequency: ${f.fall_frequency}\n  Last Fall: ${f.last_fall_date}\n  Witnessed: ${ans(f.last_fall_witnessed)}\n  Description: ${f.fall_description}` : ""}
Steady Gait: ${ans(f.steady_gait)}${f.steady_gait === false ? `\n  Mobility Aid: ${f.mobility_aid || "[Not Answered]"}` : ""}
PT/Home Health: ${ans(f.has_pt_home_health)}

SECTION 7: SLEEP AND ROUTINE
Sleeps Through Night: ${ans(f.sleeps_through_night)}${f.sleeps_through_night === false ? `\n  Explanation: ${f.sleep_explanation}\n  Night Activities: ${f.night_activity_description}` : ""}
Night Assistance Required: ${ans(f.night_assistance_required)}
Daily Routine: ${f.daily_routine || "[Not Provided]"}
Sleeping Aids: ${ans(f.has_sleeping_aids)}${f.has_sleeping_aids === true ? `\n  Details: ${f.sleeping_aids_details}` : f.has_sleeping_aids === false ? `\n  Discharge Plan: ${f.sleeping_aids_discharge_plan}` : ""}

SECTION 8: SOCIAL AND EMOTIONAL NEEDS
Needy or Demanding: ${ans(f.needy_or_demanding)}${f.needy_or_demanding === true ? `\n  Behaviors: ${f.needy_behaviors_description}` : ""}
Social Behavior: ${f.social_behavior.length ? f.social_behavior.join(", ") : "[Not Answered]"}
Participates in Activities: ${ans(f.participates_in_activities)}
Responds to Staff: ${ans(f.responds_to_staff)}
Profession Before Retirement: ${f.profession_before_retirement || "[Not Provided]"}
Activity Preferences: ${f.activity_preference || "[Not Provided]"}

SECTION 9: FAMILY INVOLVEMENT
Family Contact: ${f.family_contact_name || "[Not Provided]"} (${f.family_relationship || "Relationship unknown"})
Involvement Level: ${f.family_involvement_level || "[Not Answered]"}
Family Supportive: ${ans(f.family_supportive)}
Family Expectations: ${f.family_expectations || "[Not Provided]"}
Update Frequency: ${f.family_update_frequency || "[Not Answered]"}

SECTION 10: ASSESSMENT SUMMARY
Appropriate for RCFE: ${ans(f.appropriate_for_rcfe)}
Suggested Supervision Level: ${f.suggested_supervision_level || "[Not Provided]"}
Special Considerations: ${f.special_considerations || "[Not Provided]"}
Assessor Signature: ${f.assessor_signature || "[Not Signed]"}

SECTION 11: PHOTO DOCUMENTATION
Photo: ${f.photo_url ? "Uploaded" : "[Not Provided]"}
Date Taken: ${f.photo_date_taken || "[Not Provided]"}
Submitted By: ${f.photo_submitted_by || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `Dementia Assessment - ${f.full_name || "New"}`, "dementia_assessment", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-purple-600 to-indigo-700" icon={Brain} iconBg="bg-purple-500"
        title="Dementia Health Assessment" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <ImportantNotice color="red">
              IMPORTANT: If the hospital or SNF does not have answers to any of the following questions, you are responsible for contacting the previous facility, family, placement agent, or last known provider to gather the information.
            </ImportantNotice>

            <SectionCard number="1" icon={Brain} iconColor="bg-purple-500" title="Client Identification">
              <div className="grid grid-cols-2 gap-4">
                {[["full_name","Full Name"],["date_of_birth","Date of Birth"],["age","Age"],["assessment_date","Assessment Date"],["assessed_by","Assessed By"],["primary_contact","Primary Contact"]].map(([field,label]) => (
                  <div key={field}>
                    <Label className="text-xs text-gray-600">{label}</Label>
                    <Input value={f[field]} onChange={e => set(field, e.target.value)} className="mt-1" type={field.includes("date") ? "date" : "text"} />
                  </div>
                ))}
                <div>
                  <Label className="text-xs text-gray-600">Gender</Label>
                  <div className="flex gap-4 mt-2">
                    {["Male","Female","Other"].map(g => (
                      <label key={g} className="flex items-center gap-2 cursor-pointer">
                        <input type="radio" checked={f.gender===g} onChange={() => set("gender",g)} className="accent-purple-600" />
                        <span className="text-sm">{g}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div>
                <Label className="text-xs text-gray-600">Has capacity to sign?</Label>
                <YesNoRadio field="has_capacity_to_sign" value={f.has_capacity_to_sign} onChange={set} />
              </div>
              {f.has_capacity_to_sign === false && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 space-y-3">
                  <p className="text-sm font-medium text-yellow-800">Capacity Details</p>
                  {[["has_conservator","Has Conservator?"],["pathway_to_conserved","Pathway to Conserved?"],["conservatorship_appointment_set","Conservatorship Appointment Set?"],["aps_caseworker_involved","APS Caseworker Involved?"]].map(([field,label]) => (
                    <div key={field}><Label className="text-xs">{label}</Label><YesNoRadio field={field} value={f[field]} onChange={set} /></div>
                  ))}
                  <div><Label className="text-xs">Discharge Plan</Label><Input value={f.discharge_plan} onChange={e => set("discharge_plan",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
            </SectionCard>

            <SectionCard number="2" iconColor="bg-purple-500" title="Dementia History">
              <div className="grid grid-cols-2 gap-4">
                {[["dementia_type","Dementia Type"],["diagnosis_date","Diagnosis Date"],["diagnosed_by","Diagnosed By"],["previous_placements","Previous Placements"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1" type={field.includes("date")?"date":"text"} /></div>
                ))}
              </div>
              {[["progression_observed","Progression Observed"],["reason_for_leaving_last","Reason for Leaving Last Facility"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Textarea value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              ))}
            </SectionCard>

            <SectionCard number="3" iconColor="bg-purple-500" title="Medication History & Compliance">
              <div><Label className="text-xs text-gray-600">Current Medications</Label><Textarea value={f.current_medications} onChange={e => set("current_medications",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div>
                <Label className="text-xs text-gray-600">Medication Compliance</Label>
                <div className="flex gap-4 mt-2">
                  {["Compliant","Non-Compliant"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.medication_compliance===o} onChange={() => set("medication_compliance",o)} /><span className="text-sm">{o}</span></label>)}
                </div>
              </div>
              <div><Label className="text-xs text-gray-600">Has Refused Medications?</Label><YesNoRadio field="has_refused_meds" value={f.has_refused_meds} onChange={set} /></div>
              {f.has_refused_meds === false && <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3"><Textarea placeholder="Medication refusal explanation..." value={f.med_refusal_explanation} onChange={e => set("med_refusal_explanation",e.target.value)} rows={2} className="text-sm" /></div>}
            </SectionCard>

            <SectionCard number="4" iconColor="bg-purple-500" title="Behavioral Symptoms">
              <div>
                <Label className="text-xs text-gray-600">Aggression Types</Label>
                <div className="flex gap-4 mt-2">
                  {["Verbal","Physical","Property Destruction"].map(t => (
                    <label key={t} className="flex items-center gap-2 cursor-pointer">
                      <Checkbox checked={f.aggression_types.includes(t)} onCheckedChange={() => toggleCheck("aggression_types",t)} />
                      <span className="text-sm">{t}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div><Label className="text-xs text-gray-600">Aggression Triggers</Label><Textarea value={f.aggression_triggers} onChange={e => set("aggression_triggers",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              <div><Label className="text-xs text-gray-600">Redirectable When Upset?</Label><YesNoRadio field="redirectable_when_upset" value={f.redirectable_when_upset} onChange={set} /></div>
              {f.redirectable_when_upset === false && <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3"><Textarea placeholder="Redirection explanation..." value={f.redirection_explanation} onChange={e => set("redirection_explanation",e.target.value)} rows={2} className="text-sm" /></div>}
              <div><Label className="text-xs text-gray-600">Redirection Techniques</Label><Textarea value={f.redirection_techniques} onChange={e => set("redirection_techniques",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              <div><Label className="text-xs text-gray-600">Sundowning?</Label><YesNoRadio field="sundowning" value={f.sundowning} onChange={set} /></div>
              {f.sundowning === true && <div><Label className="text-xs text-gray-600">Sundowning Behaviors</Label><Textarea value={f.sundowning_behaviors} onChange={e => set("sundowning_behaviors",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
            </SectionCard>

            <SectionCard number="5" iconColor="bg-purple-500" title="Elopement / AWOL Behavior">
              <div><Label className="text-xs text-gray-600">Attempted Elopement?</Label><YesNoRadio field="attempted_elopement" value={f.attempted_elopement} onChange={set} /></div>
              {f.attempted_elopement === true && (
                <div className="grid grid-cols-2 gap-3 bg-orange-50 border border-orange-200 rounded-lg p-3">
                  {[["elopement_frequency","Frequency"],["last_elopement_incident","Last Incident Date"],["elopement_times_of_day","Times of Day"]].map(([field,label]) => (
                    <div key={field}><Label className="text-xs">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field.includes("incident")?"date":"text"} /></div>
                  ))}
                  <div className="col-span-2"><Label className="text-xs">Method</Label><Textarea value={f.elopement_method} onChange={e => set("elopement_method",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
                  <div><Label className="text-xs">Risk Level</Label>
                    <div className="flex gap-3 mt-1">{["Low","Moderate","High"].map(r => <label key={r} className="flex items-center gap-1 cursor-pointer"><input type="radio" checked={f.elopement_risk_level===r} onChange={() => set("elopement_risk_level",r)} /><span className="text-sm">{r}</span></label>)}</div>
                  </div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Exit-Seeking Behaviors?</Label><YesNoRadio field="exit_seeking_behaviors" value={f.exit_seeking_behaviors} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="6" iconColor="bg-purple-500" title="Physical Condition">
              <div>
                <Label className="text-xs text-gray-600">Incontinence</Label>
                <div className="flex gap-4 mt-2">
                  {["Urinary","Bowel","Both","None"].map(t => (
                    <label key={t} className="flex items-center gap-2 cursor-pointer">
                      <Checkbox checked={f.incontinence_types.includes(t)} onCheckedChange={() => toggleCheck("incontinence_types",t)} />
                      <span className="text-sm">{t}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div><Label className="text-xs text-gray-600">Skin Breakdown?</Label><YesNoRadio field="skin_breakdown" value={f.skin_breakdown} onChange={set} /></div>
              {f.skin_breakdown === true && <div><Label className="text-xs">Location</Label><Input value={f.skin_breakdown_location} onChange={e => set("skin_breakdown_location",e.target.value)} className="mt-1 text-sm" /></div>}
              <div><Label className="text-xs text-gray-600">History of Falls?</Label><YesNoRadio field="history_of_falls" value={f.history_of_falls} onChange={set} /></div>
              {f.history_of_falls === true && (
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Frequency</Label><Input value={f.fall_frequency} onChange={e => set("fall_frequency",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Last Fall Date</Label><Input type="date" value={f.last_fall_date} onChange={e => set("last_fall_date",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Steady Gait?</Label><YesNoRadio field="steady_gait" value={f.steady_gait} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">PT / Home Health?</Label><YesNoRadio field="has_pt_home_health" value={f.has_pt_home_health} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="7" iconColor="bg-purple-500" title="Sleep and Routine">
              <div><Label className="text-xs text-gray-600">Sleeps Through Night?</Label><YesNoRadio field="sleeps_through_night" value={f.sleeps_through_night} onChange={set} /></div>
              {f.sleeps_through_night === false && (<>
                <div><Label className="text-xs">Sleep Explanation</Label><Textarea value={f.sleep_explanation} onChange={e => set("sleep_explanation",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
                <div><Label className="text-xs">Night Activity Description</Label><Textarea value={f.night_activity_description} onChange={e => set("night_activity_description",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              </>)}
              <div><Label className="text-xs text-gray-600">Daily Routine</Label><Textarea value={f.daily_routine} onChange={e => set("daily_routine",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div><Label className="text-xs text-gray-600">Uses Sleeping Aids?</Label><YesNoRadio field="has_sleeping_aids" value={f.has_sleeping_aids} onChange={set} /></div>
              {f.has_sleeping_aids === true && <div><Input placeholder="Sleeping aid details..." value={f.sleeping_aids_details} onChange={e => set("sleeping_aids_details",e.target.value)} className="mt-1 text-sm" /></div>}
            </SectionCard>

            <SectionCard number="8" iconColor="bg-purple-500" title="Social and Emotional Needs">
              <div><Label className="text-xs text-gray-600">Needy or Demanding?</Label><YesNoRadio field="needy_or_demanding" value={f.needy_or_demanding} onChange={set} /></div>
              <div>
                <Label className="text-xs text-gray-600">Social Behavior</Label>
                <div className="flex gap-4 mt-2">
                  {["Withdrawn","Friendly","Talkative"].map(t => <label key={t} className="flex items-center gap-2 cursor-pointer"><Checkbox checked={f.social_behavior.includes(t)} onCheckedChange={() => toggleCheck("social_behavior",t)} /><span className="text-sm">{t}</span></label>)}
                </div>
              </div>
              <div><Label className="text-xs text-gray-600">Participates in Activities?</Label><YesNoRadio field="participates_in_activities" value={f.participates_in_activities} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Responds to Staff?</Label><YesNoRadio field="responds_to_staff" value={f.responds_to_staff} onChange={set} /></div>
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Profession Before Retirement</Label><Input value={f.profession_before_retirement} onChange={e => set("profession_before_retirement",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <div><Label className="text-xs text-gray-600">Activity Preferences</Label><Textarea value={f.activity_preference} onChange={e => set("activity_preference",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
            </SectionCard>

            <SectionCard number="9" iconColor="bg-purple-500" title="Family Involvement">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Family Contact Name</Label><Input value={f.family_contact_name} onChange={e => set("family_contact_name",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Relationship</Label><Input value={f.family_relationship} onChange={e => set("family_relationship",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <div><Label className="text-xs text-gray-600">Involvement Level</Label>
                <div className="flex gap-4 mt-2">{["Daily","Weekly","Monthly","Rarely"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.family_involvement_level===o} onChange={() => set("family_involvement_level",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div><Label className="text-xs text-gray-600">Family Supportive?</Label><YesNoRadio field="family_supportive" value={f.family_supportive} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Family Expectations</Label><Textarea value={f.family_expectations} onChange={e => set("family_expectations",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
            </SectionCard>

            <SectionCard number="10" iconColor="bg-purple-500" title="Assessment Summary">
              <div><Label className="text-xs text-gray-600">Appropriate for RCFE?</Label><YesNoRadio field="appropriate_for_rcfe" value={f.appropriate_for_rcfe} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Suggested Supervision Level</Label><Input value={f.suggested_supervision_level} onChange={e => set("suggested_supervision_level",e.target.value)} className="mt-1 text-sm" /></div>
              <div><Label className="text-xs text-gray-600">Special Considerations</Label><Textarea value={f.special_considerations} onChange={e => set("special_considerations",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div><Label className="text-xs text-gray-600">Assessor Signature</Label><Input value={f.assessor_signature} onChange={e => set("assessor_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
            </SectionCard>

            <SectionCard number="11" iconColor="bg-purple-500" title="Photo Documentation">
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
                {f.photo_url ? (
                  <div className="space-y-3">
                    <SignedImage src={f.photo_url} alt="Client" className="max-w-xs mx-auto rounded-lg shadow-md" />
                    <p className="text-sm text-green-600 font-medium">Photo uploaded successfully</p>
                    <label className="cursor-pointer inline-block">
                      <Button variant="outline" size="sm" asChild><span>Change Photo</span></Button>
                      <input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
                    </label>
                  </div>
                ) : (
                  <label className="cursor-pointer block">
                    <Camera className="w-12 h-12 mx-auto text-gray-400 mb-2" />
                    <p className="text-sm text-gray-600 mb-2">Upload a current client photo</p>
                    <Button variant="outline" size="sm" asChild><span>{isUploadingPhoto ? "Uploading..." : "Upload Photo"}</span></Button>
                    <input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} disabled={isUploadingPhoto} />
                  </label>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4 mt-3">
                <div><Label className="text-xs text-gray-600">Date Taken</Label><Input type="date" value={f.photo_date_taken} onChange={e => set("photo_date_taken",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Submitted By</Label><Input value={f.photo_submitted_by} onChange={e => set("photo_submitted_by",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>
          </div>

          {/* Right Sidebar */}
          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-purple-50 to-indigo-50 border-purple-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Assessment Status</h3>
                <SummaryField label="Client Name" value={f.full_name} />
                <SummaryField label="Assessment Date" value={f.assessment_date} />
                <SummaryField label="Assessed By" value={f.assessed_by} />
                {f.appropriate_for_rcfe !== null && (
                  <div className={`p-3 rounded-lg text-sm font-semibold text-center ${f.appropriate_for_rcfe ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                    {f.appropriate_for_rcfe ? "✓ Appropriate for RCFE" : "✗ Not Appropriate for RCFE"}
                  </div>
                )}
                <Button variant="outline" size="sm" className="w-full text-purple-700 border-purple-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Dementia Health Assessment" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}