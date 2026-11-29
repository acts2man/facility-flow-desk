import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Heart, Camera } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import SignedImage from "@/components/ui/SignedImage";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

export default function HeavyCareAssessmentGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    full_name:"", date_of_birth:"", age:"", gender:null, assessment_date:"", assessed_by:"", primary_contact:"", weight:"",
    current_diagnoses:"", past_medical_history:"",
    wound_care_pressure_sores:null, wound_care_explanation:"", pressure_sore_stage:"",
    sore_care_plan:"", stage_34_discharge_plan:"", wound_care_followed_by:[],
    catheter_discharge_plan:"", colostomy_discharge_plan:"", supplies_provider:"",
    incontinence_types:[], incontinence_explanation:"",
    current_medications:"", medication_compliant:null, medication_compliance_explanation:"",
    insulin_dependent:null, oral_diabetes_medication:null, oral_diabetes_explanation:"",
    can_self_inject:null, insulin_discharge_plan:"", can_test_blood_sugar:null,
    client_can_transfer_self:null, transfer_explanation:"",
    requires_hoyer_lift:null, hoyer_explanation:"",
    staff_needed_for_transfer:"", client_assists_transfer:null, assist_explanation:"", dme_needed:"",
    needy_demanding_behavior:null, needy_explanation:"",
    complaints_to_ombudsman:null, ombudsman_explanation:"",
    primary_family_contact:"", family_involvement_frequency:null,
    family_difficult_complainers:null, family_difficult_explanation:"",
    behaviors_description:"", facilities_count:"", left_last_facility_reason:"", hospital_visits_6mo:"",
    room_type:null, room_type_explanation:"",
    room_move_in_ready:null, room_ready_explanation:"",
    room_furnished:null, room_furnished_explanation:"",
    bedridden_room:null, bedridden_explanation:"",
    hospice_waiver_available:null, hospice_explanation:"",
    caregiver_assigned:"", caregivers_on_shift:"", administrator_on_site:"",
    staff_strengths:"", staff_weaknesses:"",
    placement_justification:"",
    photo_url:"", photo_date:"", photo_submitted_by:"",
    transportation_payer:"", transportation_companion:"",
    shower_adl:null, shower_staff_required:"",
    dressing_adl:null, dressing_assistance:"",
    feeding_adl:null, toileting_adl:null, mobility_adl:null, grooming_adl:null,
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

  const generateContent = () => `HEAVY CARE ASSESSMENT
════════════════════════════════════════════

SECTION 1: CLIENT IDENTIFICATION
Name: ${f.full_name || "[Not Provided]"} | DOB: ${f.date_of_birth || "[Not Provided]"} | Age: ${f.age || "[Not Provided]"}
Gender: ${f.gender || "[Not Answered]"} | Weight: ${f.weight ? f.weight + " lbs" : "[Not Provided]"}
Assessment Date: ${f.assessment_date || "[Not Provided]"} | Assessed By: ${f.assessed_by || "[Not Provided]"}

SECTION 2: PHYSICAL HEALTH HISTORY
Current Diagnoses: ${f.current_diagnoses || "[Not Provided]"}
Past Medical History: ${f.past_medical_history || "[Not Provided]"}
Wound Care/Pressure Sores: ${ans(f.wound_care_pressure_sores)}${f.wound_care_pressure_sores === true ? `\n  Stage: ${f.pressure_sore_stage}\n  Care Plan: ${f.sore_care_plan}\n  Followed By: ${f.wound_care_followed_by.join(", ")}` : ""}
Incontinence: ${f.incontinence_types.length ? f.incontinence_types.join(", ") : "[Not Answered]"}

SECTION 3: MEDICATION & TREATMENT
Current Medications: ${f.current_medications || "[Not Provided]"}
Medication Compliant: ${ans(f.medication_compliant)}
Insulin Dependent: ${ans(f.insulin_dependent)}${f.insulin_dependent === true ? `\n  Can Self-Inject: ${ans(f.can_self_inject)}\n  Can Test Blood Sugar: ${ans(f.can_test_blood_sugar)}` : ""}
Oral Diabetes Medication: ${ans(f.oral_diabetes_medication)}

SECTION 4: MOBILITY & TRANSFERS
Can Transfer Self: ${ans(f.client_can_transfer_self)}
Requires Hoyer Lift: ${ans(f.requires_hoyer_lift)}
Staff Needed for Transfer: ${f.staff_needed_for_transfer || "[Not Provided]"}
Client Assists Transfer: ${ans(f.client_assists_transfer)}
DME Needed: ${f.dme_needed || "[Not Provided]"}

SECTION 5: BEHAVIORAL & FAMILY FACTORS
Needy/Demanding: ${ans(f.needy_demanding_behavior)}
Complaints to Ombudsman: ${ans(f.complaints_to_ombudsman)}
Primary Family Contact: ${f.primary_family_contact || "[Not Provided]"}
Family Involvement: ${f.family_involvement_frequency || "[Not Answered]"}
Family Difficult/Complainers: ${ans(f.family_difficult_complainers)}
Behaviors: ${f.behaviors_description || "[Not Provided]"}
Facilities Count: ${f.facilities_count || "[Not Provided]"}
Left Last Facility: ${f.left_last_facility_reason || "[Not Provided]"}
Hospital Visits (6mo): ${f.hospital_visits_6mo || "[Not Provided]"}

SECTION 6: ROOM & FACILITY SETUP
Room Type: ${f.room_type || "[Not Selected]"}
Move-in Ready: ${ans(f.room_move_in_ready)}
Room Furnished: ${ans(f.room_furnished)}
Bedridden Room: ${ans(f.bedridden_room)}
Hospice Waiver: ${ans(f.hospice_waiver_available)}

SECTION 7: STAFFING
Caregiver Assigned: ${f.caregiver_assigned || "[Not Provided]"}
Caregivers on Shift: ${f.caregivers_on_shift || "[Not Provided]"}
Administrator on Site: ${f.administrator_on_site || "[Not Provided]"}
Staff Strengths: ${f.staff_strengths || "[Not Provided]"}
Staff Weaknesses: ${f.staff_weaknesses || "[Not Provided]"}

SECTION 8: PLACEMENT JUSTIFICATION
${f.placement_justification || "[Not Provided]"}

SECTION 10: TRANSPORTATION
Payer: ${f.transportation_payer || "[Not Provided]"}
Companion: ${f.transportation_companion || "[Not Provided]"}

SECTION 12: ACTIVITIES OF DAILY LIVING (ADLs)
Shower: ${f.shower_adl || "[Not Answered]"}${f.shower_adl && f.shower_adl !== "Independently" ? `\n  Staff Required: ${f.shower_staff_required}` : ""}
Dressing: ${f.dressing_adl || "[Not Answered]"}
Feeding: ${f.feeding_adl || "[Not Answered]"}
Toileting: ${f.toileting_adl || "[Not Answered]"}
Mobility: ${f.mobility_adl || "[Not Answered]"}
Grooming: ${f.grooming_adl || "[Not Answered]"}

PHOTO: ${f.photo_url ? "Uploaded" : "[Not Provided]"} | Date: ${f.photo_date || "[Not Provided]"} | By: ${f.photo_submitted_by || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `Heavy Care Assessment - ${f.full_name || "New"}`, "heavy_care", editingDocument, onBack, onSave);

  const RadioGroup = ({ field, options, label }) => (
    <div>
      {label && <Label className="text-xs text-gray-600">{label}</Label>}
      <div className="flex flex-wrap gap-3 mt-2">
        {options.map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f[field]===o} onChange={() => set(field,o)} className="accent-red-600" /><span className="text-sm">{o}</span></label>)}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-red-600 to-rose-700" icon={Heart} iconBg="bg-red-500"
        title="Heavy Care Assessment" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <SectionCard number="1" icon={Heart} iconColor="bg-red-500" title="Client Identification">
              <div className="grid grid-cols-2 gap-4">
                {[["full_name","Full Name"],["date_of_birth","Date of Birth"],["age","Age"],["weight","Weight (lbs)"],["assessment_date","Assessment Date"],["assessed_by","Assessed By"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1" type={field.includes("date")?"date":field==="weight"||field==="age"?"number":"text"} /></div>
                ))}
              </div>
              <div><Label className="text-xs text-gray-600">Gender</Label>
                <div className="flex gap-4 mt-2">{["Male","Female","Other"].map(g => <label key={g} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.gender===g} onChange={() => set("gender",g)} /><span className="text-sm">{g}</span></label>)}</div>
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-red-500" title="Physical Health History">
              {[["current_diagnoses","Current Diagnoses"],["past_medical_history","Past Medical History"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Textarea value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              ))}
              <div><Label className="text-xs text-gray-600">Wound Care / Pressure Sores?</Label><YesNoRadio field="wound_care_pressure_sores" value={f.wound_care_pressure_sores} onChange={set} /></div>
              {f.wound_care_pressure_sores === true && (
                <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 space-y-3">
                  <div><Label className="text-xs">Stage</Label><Input value={f.pressure_sore_stage} onChange={e => set("pressure_sore_stage",e.target.value)} className="mt-1 text-sm" /></div>
                  <div><Label className="text-xs">Care Plan</Label><Textarea value={f.sore_care_plan} onChange={e => set("sore_care_plan",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
                  <div><Label className="text-xs">Followed By</Label>
                    <div className="flex gap-4 mt-1">{["Home Health","Nurse","Other"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.wound_care_followed_by.includes(t)} onCheckedChange={() => toggleCheck("wound_care_followed_by",t)} /><span className="text-sm">{t}</span></label>)}</div>
                  </div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Incontinence</Label>
                <div className="flex gap-4 mt-2">{["Urinary","Bowel","Both","None"].map(t => <label key={t} className="flex items-center gap-2"><Checkbox checked={f.incontinence_types.includes(t)} onCheckedChange={() => toggleCheck("incontinence_types",t)} /><span className="text-sm">{t}</span></label>)}</div>
              </div>
            </SectionCard>

            <SectionCard number="3" iconColor="bg-red-500" title="Medication & Treatment">
              <div><Label className="text-xs text-gray-600">Current Medications</Label><Textarea value={f.current_medications} onChange={e => set("current_medications",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div><Label className="text-xs text-gray-600">Medication Compliant?</Label><YesNoRadio field="medication_compliant" value={f.medication_compliant} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Insulin Dependent?</Label><YesNoRadio field="insulin_dependent" value={f.insulin_dependent} onChange={set} /></div>
              {f.insulin_dependent === true && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 space-y-2">
                  <div><Label className="text-xs">Can Self-Inject?</Label><YesNoRadio field="can_self_inject" value={f.can_self_inject} onChange={set} /></div>
                  {f.can_self_inject === false && <div><Label className="text-xs">Discharge Plan</Label><Input value={f.insulin_discharge_plan} onChange={e => set("insulin_discharge_plan",e.target.value)} className="mt-1 text-sm" /></div>}
                  <div><Label className="text-xs">Can Test Blood Sugar?</Label><YesNoRadio field="can_test_blood_sugar" value={f.can_test_blood_sugar} onChange={set} /></div>
                </div>
              )}
              <div><Label className="text-xs text-gray-600">Oral Diabetes Medication?</Label><YesNoRadio field="oral_diabetes_medication" value={f.oral_diabetes_medication} onChange={set} /></div>
            </SectionCard>

            <SectionCard number="4" iconColor="bg-red-500" title="Mobility & Transfers">
              <div><Label className="text-xs text-gray-600">Can Transfer Self?</Label><YesNoRadio field="client_can_transfer_self" value={f.client_can_transfer_self} onChange={set} /></div>
              {f.client_can_transfer_self !== null && <div><Textarea placeholder="Explanation..." value={f.transfer_explanation} onChange={e => set("transfer_explanation",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div><Label className="text-xs text-gray-600">Requires Hoyer Lift?</Label><YesNoRadio field="requires_hoyer_lift" value={f.requires_hoyer_lift} onChange={set} /></div>
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Staff Needed for Transfer</Label><Input type="number" value={f.staff_needed_for_transfer} onChange={e => set("staff_needed_for_transfer",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <div><Label className="text-xs text-gray-600">DME Needed</Label><Textarea value={f.dme_needed} onChange={e => set("dme_needed",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
            </SectionCard>

            <SectionCard number="5" iconColor="bg-red-500" title="Behavioral & Family Factors">
              <div><Label className="text-xs text-gray-600">Needy / Demanding Behavior?</Label><YesNoRadio field="needy_demanding_behavior" value={f.needy_demanding_behavior} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Complaints to Ombudsman?</Label><YesNoRadio field="complaints_to_ombudsman" value={f.complaints_to_ombudsman} onChange={set} /></div>
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Primary Family Contact</Label><Input value={f.primary_family_contact} onChange={e => set("primary_family_contact",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Facilities Count</Label><Input value={f.facilities_count} onChange={e => set("facilities_count",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Hospital Visits (6 mo)</Label><Input value={f.hospital_visits_6mo} onChange={e => set("hospital_visits_6mo",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <RadioGroup field="family_involvement_frequency" label="Family Involvement Frequency" options={["Daily","Weekly","Monthly"]} />
              <div><Label className="text-xs text-gray-600">Behaviors Description</Label><Textarea value={f.behaviors_description} onChange={e => set("behaviors_description",e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              <div><Label className="text-xs text-gray-600">Left Last Facility — Reason</Label><Textarea value={f.left_last_facility_reason} onChange={e => set("left_last_facility_reason",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
            </SectionCard>

            <SectionCard number="6" iconColor="bg-red-500" title="Room & Facility Setup">
              <RadioGroup field="room_type" label="Room Type" options={["Private","Semi-private"]} />
              {[["room_move_in_ready","Move-in Ready?"],["room_furnished","Room Furnished?"],["bedridden_room","Bedridden Room?"],["hospice_waiver_available","Hospice Waiver Available?"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><YesNoRadio field={field} value={f[field]} onChange={set} /></div>
              ))}
            </SectionCard>

            <SectionCard number="7" iconColor="bg-red-500" title="Staffing">
              <div className="grid grid-cols-2 gap-4">
                {[["caregiver_assigned","Caregiver Assigned"],["caregivers_on_shift","Caregivers on Shift"],["administrator_on_site","Administrator on Site"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field==="caregivers_on_shift"?"number":"text"} /></div>
                ))}
              </div>
              {[["staff_strengths","Staff Strengths"],["staff_weaknesses","Staff Weaknesses"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Textarea value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              ))}
            </SectionCard>

            <SectionCard number="8" iconColor="bg-red-500" title="Placement Justification">
              <Textarea value={f.placement_justification} onChange={e => set("placement_justification",e.target.value)} className="text-sm" rows={4} placeholder="Document rationale for heavy care placement..." />
            </SectionCard>

            <SectionCard number="9" iconColor="bg-red-500" title="Photo Submission">
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
                {f.photo_url ? (
                  <div className="space-y-3"><SignedImage src={f.photo_url} alt="Client" className="max-w-xs mx-auto rounded-lg shadow-md" /><p className="text-sm text-green-600 font-medium">Photo uploaded</p><label className="cursor-pointer inline-block"><Button variant="outline" size="sm" asChild><span>Change Photo</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} /></label></div>
                ) : (
                  <label className="cursor-pointer block"><Camera className="w-12 h-12 mx-auto text-gray-400 mb-2" /><p className="text-sm text-gray-600 mb-2">Upload client photo and room photo</p><Button variant="outline" size="sm" asChild><span>{isUploadingPhoto?"Uploading...":"Upload Photo"}</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} disabled={isUploadingPhoto} /></label>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4 mt-3">
                <div><Label className="text-xs">Date</Label><Input type="date" value={f.photo_date} onChange={e => set("photo_date",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs">Submitted By</Label><Input value={f.photo_submitted_by} onChange={e => set("photo_submitted_by",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>

            <SectionCard number="10" iconColor="bg-red-500" title="Transportation">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Transportation Payer</Label><Input value={f.transportation_payer} onChange={e => set("transportation_payer",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Companion</Label><Input value={f.transportation_companion} onChange={e => set("transportation_companion",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>

            <SectionCard number="11" iconColor="bg-red-500" title="Supporting Documentation Note">
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                <p className="text-sm text-amber-800">If resident is non-ambulatory but appears bedridden, can the hospital provide supportive documentation indicating why, in their professional opinion, they feel the resident qualifies as non-ambulatory?</p>
              </div>
            </SectionCard>

            <SectionCard number="12" iconColor="bg-red-500" title="Activities of Daily Living (ADLs)">
              <div className="space-y-4">
                <RadioGroup field="shower_adl" label="Shower" options={["Independently","With assistance","Bed bath"]} />
                {f.shower_adl && f.shower_adl !== "Independently" && <div><Label className="text-xs">Staff Required</Label><Input type="number" value={f.shower_staff_required} onChange={e => set("shower_staff_required",e.target.value)} className="mt-1 text-sm w-24" /></div>}
                <RadioGroup field="dressing_adl" label="Dressing" options={["Self","Needs help","Fully dependent"]} />
                <RadioGroup field="feeding_adl" label="Feeding" options={["Self","Needs help","Fully dependent"]} />
                <RadioGroup field="toileting_adl" label="Toileting" options={["Self","Needs help","Fully dependent"]} />
                <RadioGroup field="mobility_adl" label="Mobility" options={["Independent","Needs assistance","Bedbound"]} />
                <RadioGroup field="grooming_adl" label="Grooming" options={["Self","Needs help"]} />
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-red-50 to-rose-50 border-red-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Assessment Status</h3>
                <SummaryField label="Client Name" value={f.full_name} />
                <SummaryField label="Assessment Date" value={f.assessment_date} />
                <SummaryField label="Assessed By" value={f.assessed_by} />
                {f.weight && <SummaryField label="Weight" value={`${f.weight} lbs`} />}
                <Button variant="outline" size="sm" className="w-full text-red-700 border-red-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Heavy Care Assessment" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}