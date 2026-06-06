import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Stethoscope } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

const PHYSICAL_HEALTH_ROWS = [
  ["hearing_loss","Hearing Loss"],["vision_loss","Vision Loss"],["wears_dentures","Wears Dentures"],
  ["wears_prosthesis","Wears Prosthesis"],["special_diet","Special Diet"],["substance_abuse","Substance Abuse"],
  ["alcohol_use","Use of Alcohol"],["nicotine_use","Use of Nicotine"],["bowel_incontinence","Bowel Incontinence"],
  ["bladder_incontinence","Bladder Incontinence"],["motor_impairment","Motor Impairment/Paralysis"],
  ["requires_repositioning","Requires Assistance Repositioning/Transferring"],["skin_condition","History of Skin Condition or Breakdown"],
];

const SELF_CARE_ROWS = [
  ["bathe_self","Able to Bathe Self"],["dress_groom","Dress/Groom"],["feed_self","Feed Self"],
  ["toileting","Toileting"],["manage_cash","Manage Cash"],["communicate","Communicate"],
  ["follow_directions","Follow Directions"],["leave_unsupervised","Leave Facility Unsupervised"],
];

const MENTAL_HEALTH_ROWS = [
  ["depressed","Depressed"],["suicidal_ideation","Suicidal Ideation"],["self_abuse","Self-Abuse"],["mh_other","Other"],
];

const BEHAVIORAL_ROWS = [
  ["disorientation","Disorientation"],["lack_hazard_awareness","Lack of Hazard Awareness"],
  ["lack_impulse_control","Lack of Impulse Control"],["unsafe_wandering","Unsafe Wandering"],
  ["elopement","Elopement"],["frustration_expressions","Expressions of Frustration"],
  ["hallucinations","Hallucinations"],["behavioral_other","Other"],
];

const MEDICATION_ROWS = [
  ["administer_own_rx","Administer Own Prescription Medications"],["administer_own_injections","Administer Own Injections"],
  ["perform_glucose_testing","Perform Own Glucose Testing"],["administer_own_prn","Administer Own PRN Medications"],
  ["administer_own_oxygen","Administer Own Oxygen"],["store_own_medications","Store Own Medications"],
];

export default function MedicalAssessmentGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  
  const makeRowState = (rows) => rows.reduce((acc, [key]) => ({
    ...acc,
    [`${key}_yn`]: null, [`${key}_device`]: "", [`${key}_explain`]: ""
  }), {});
  const makeSelfCareState = (rows) => rows.reduce((acc, [key]) => ({
    ...acc, [`${key}_yn`]: null, [`${key}_explain`]: ""
  }), {});
  const makeMedState = (rows) => rows.reduce((acc, [key]) => ({
    ...acc, [`${key}_yn`]: null, [`${key}_na`]: false, [`${key}_explain`]: ""
  }), {});

  const [f, setF] = useState({
    facility_name:"", facility_contact:"", facility_phone:"", facility_email:"",
    facility_address:"", facility_city:"", facility_zip:"",
    resident_name:"", resident_dob:"", resident_age:"", resident_address:"", resident_city:"", resident_zip:"",
    authorization_signature:"", authorization_date:"",
    exam_date:"", gender:"", height:"", weight:"", blood_pressure:"",
    diagnoses_yn:null, diagnoses_description:"", diagnoses_treatment:"", diagnoses_self_manage:null, diagnoses_assist:"",
    cognitive_yn:null, cognitive_description:"", cognitive_treatment:"", cognitive_self_manage:null, cognitive_assist:"",
    infectious_yn:null, infectious_description:"", infectious_treatment:"", infectious_self_manage:null, infectious_assist:"",
    contagious_yn:null, contagious_description:"", contagious_treatment:"", contagious_self_manage:null, contagious_assist:"",
    other_conditions_yn:null, other_conditions_description:"", other_conditions_treatment:"",
    allergies_yn:null, allergies_description:"",
    tb_test_given:"", tb_test_read:"", tb_test_type:"", tb_test_results:"", tb_action_taken:"",
    overall_physical_health:"",
    ...makeRowState(PHYSICAL_HEALTH_ROWS),
    ...makeSelfCareState(SELF_CARE_ROWS),
    overall_mental_health:"",
    ...makeSelfCareState(MENTAL_HEALTH_ROWS.map(([k,l]) => [k,l])),
    ...makeSelfCareState(BEHAVIORAL_ROWS.map(([k,l]) => [k,l])),
    access_personal_care:null, access_disinfectants:null, access_nutritional:null,
    proximity_ranges:null, proximity_fishponds:null, proximity_birdbaths:null,
    ...makeMedState(MEDICATION_ROWS),
    able_transfer_independently:null,
    fire_clearance_status:null, nonambulatory_based_on:null,
    bedridden_illness:false, bedridden_illness_desc:"",
    bedridden_surgery:false, bedridden_surgery_desc:"",
    bedridden_other:false, bedridden_other_desc:"",
    bedridden_days:"", bedridden_estimated_date:"", bedridden_permanent_explanation:"",
    hospice_care:null, hospice_terminal_illness:"",
    professional_name_address:"", professional_phone:"", professional_email:"",
    professional_length_of_care:"", professional_signature:"", professional_signature_date:"",
    ...init,
  });
  const set = (field, val) => setF(p => ({ ...p, [field]: val }));

  const renderRow = (key, label, showDevice = true) => (
    <div key={key} className="grid grid-cols-12 gap-2 items-center py-2 border-b border-gray-100">
      <div className="col-span-3 text-xs text-gray-700">{label}</div>
      <div className="col-span-2 flex gap-2">
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===true} onChange={() => set(`${key}_yn`,true)} className="accent-blue-600" /><span className="text-xs">Yes</span></label>
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===false} onChange={() => set(`${key}_yn`,false)} className="accent-blue-600" /><span className="text-xs">No</span></label>
      </div>
      {showDevice ? <Input className="col-span-3 h-7 text-xs" placeholder="Device" value={f[`${key}_device`]||""} onChange={e => set(`${key}_device`,e.target.value)} /> : <div className="col-span-3" />}
      <Input className="col-span-4 h-7 text-xs" placeholder="Explain" value={f[`${key}_explain`]||""} onChange={e => set(`${key}_explain`,e.target.value)} />
    </div>
  );

  const renderSelfCareRow = (key, label) => (
    <div key={key} className="grid grid-cols-12 gap-2 items-center py-2 border-b border-gray-100">
      <div className="col-span-5 text-xs text-gray-700">{label}</div>
      <div className="col-span-2 flex gap-2">
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===true} onChange={() => set(`${key}_yn`,true)} className="accent-blue-600" /><span className="text-xs">Yes</span></label>
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===false} onChange={() => set(`${key}_yn`,false)} className="accent-blue-600" /><span className="text-xs">No</span></label>
      </div>
      <Input className="col-span-5 h-7 text-xs" placeholder="Explain" value={f[`${key}_explain`]||""} onChange={e => set(`${key}_explain`,e.target.value)} />
    </div>
  );

  const renderMedRow = (key, label) => (
    <div key={key} className="grid grid-cols-12 gap-2 items-center py-2 border-b border-gray-100">
      <div className="col-span-4 text-xs text-gray-700">{label}</div>
      <div className="col-span-4 flex gap-3">
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===true} onChange={() => set(`${key}_yn`,true)} /><span className="text-xs">Yes</span></label>
        <label className="flex items-center gap-1"><input type="radio" checked={f[`${key}_yn`]===false} onChange={() => set(`${key}_yn`,false)} /><span className="text-xs">No</span></label>
        <label className="flex items-center gap-1"><Checkbox checked={!!f[`${key}_na`]} onCheckedChange={v => set(`${key}_na`,v)} /><span className="text-xs">N/A</span></label>
      </div>
      <Input className="col-span-4 h-7 text-xs" placeholder="Explain" value={f[`${key}_explain`]||""} onChange={e => set(`${key}_explain`,e.target.value)} />
    </div>
  );

  const generateContent = () => `LIC 602A — MEDICAL ASSESSMENT
(Residential Care Facility for the Elderly)
════════════════════════════════════════════

SECTION I: FACILITY INFORMATION
${f.facility_name || "[Not Provided]"}
Contact: ${f.facility_contact || "[Not Provided]"} | Phone: ${f.facility_phone || "[Not Provided]"}
Email: ${f.facility_email || "[Not Provided]"}
${f.facility_address || "[Not Provided]"}, ${f.facility_city || "[City]"}, ${f.facility_zip || "[ZIP]"}

SECTION II: RESIDENT INFORMATION
Name: ${f.resident_name || "[Not Provided]"}
DOB: ${f.resident_dob || "[Not Provided]"} | Age: ${f.resident_age || "[Not Provided]"}
${f.resident_address || "[Not Provided]"}, ${f.resident_city || "[City]"}, ${f.resident_zip || "[ZIP]"}

SECTION III: AUTHORIZATION
Signature: ${f.authorization_signature || "[Not Signed]"} | Date: ${f.authorization_date || "[Not Provided]"}

SECTION IV: EXAM INFORMATION
Date: ${f.exam_date || "[Not Provided]"} | Gender: ${f.gender || "[Not Provided]"}
Height: ${f.height || "[Not Provided]"} | Weight: ${f.weight || "[Not Provided]"} | BP: ${f.blood_pressure || "[Not Provided]"}

DIAGNOSIS/CONDITIONS
Diagnoses: ${ans(f.diagnoses_yn)}${f.diagnoses_yn===true?`\n  Description: ${f.diagnoses_description}\n  Treatment: ${f.diagnoses_treatment}`:""}
Cognitive Conditions: ${ans(f.cognitive_yn)}${f.cognitive_yn===true?`\n  Description: ${f.cognitive_description}`:""}
Infectious Diseases: ${ans(f.infectious_yn)}${f.infectious_yn===true?`\n  Description: ${f.infectious_description}`:""}
Contagious Diseases: ${ans(f.contagious_yn)}${f.contagious_yn===true?`\n  Description: ${f.contagious_description}`:""}
Allergies: ${ans(f.allergies_yn)}${f.allergies_yn===true?`\n  Description: ${f.allergies_description}`:""}

TB TEST
Date Given: ${f.tb_test_given || "[Not Provided]"} | Date Read: ${f.tb_test_read || "[Not Provided]"}
Type: ${f.tb_test_type || "[Not Provided]"} | Results: ${f.tb_test_results || "[Not Provided]"}

SECTION 1: OVERALL PHYSICAL HEALTH — ${f.overall_physical_health || "[Not Selected]"}
${PHYSICAL_HEALTH_ROWS.map(([k,l]) => `${l}: ${ans(f[`${k}_yn`])}${f[`${k}_device`]?` [Device: ${f[`${k}_device`]}]`:""}${f[`${k}_explain`]?` — ${f[`${k}_explain`]}`:""}` ).join("\n")}

SECTION 2: CAPACITY FOR SELF-CARE
${SELF_CARE_ROWS.map(([k,l]) => `${l}: ${ans(f[`${k}_yn`])}${f[`${k}_explain`]?` — ${f[`${k}_explain`]}`:""}` ).join("\n")}

SECTION 3: OVERALL MENTAL HEALTH — ${f.overall_mental_health || "[Not Selected]"}
${MENTAL_HEALTH_ROWS.map(([k,l]) => `${l}: ${ans(f[`${k}_yn`])}${f[`${k}_explain`]?` — ${f[`${k}_explain`]}`:""}` ).join("\n")}

SECTION 4: BEHAVIORAL EXPRESSIONS
${BEHAVIORAL_ROWS.map(([k,l]) => `${l}: ${ans(f[`${k}_yn`])}${f[`${k}_explain`]?` — ${f[`${k}_explain`]}`:""}` ).join("\n")}

SECTION 5: ACCESS TO ITEMS
Personal Care Items: ${ans(f.access_personal_care)}
Disinfectants: ${ans(f.access_disinfectants)}
Nutritional Items: ${ans(f.access_nutritional)}
Ranges/Ovens supervision: ${ans(f.proximity_ranges)}
Fishponds/Pools supervision: ${ans(f.proximity_fishponds)}

SECTION 6: MEDICATION MANAGEMENT
${MEDICATION_ROWS.map(([k,l]) => `${l}: ${f[`${k}_na`]?"N/A":ans(f[`${k}_yn`])}${f[`${k}_explain`]?` — ${f[`${k}_explain`]}`:""}` ).join("\n")}

AMBULATORY STATUS
Able to Transfer Independently: ${ans(f.able_transfer_independently)}
Fire Clearance Status: ${f.fire_clearance_status || "[Not Selected]"}${f.fire_clearance_status==="Nonambulatory"?`\n  Based On: ${f.nonambulatory_based_on||"[Not Selected]"}` : ""}${f.fire_clearance_status==="Bedridden"?`\n  Duration: ${f.bedridden_days||"[Not Provided]"} days` : ""}
Hospice Care: ${ans(f.hospice_care)}${f.hospice_care===true?`\n  Terminal Illness: ${f.hospice_terminal_illness}`:""}

SECTION V: LICENSED MEDICAL PROFESSIONAL
${f.professional_name_address || "[Not Provided]"}
Phone: ${f.professional_phone || "[Not Provided]"} | Email: ${f.professional_email || "[Not Provided]"}
Length of Care: ${f.professional_length_of_care || "[Not Provided]"}
Signature: ${f.professional_signature || "[Not Signed]"} | Date: ${f.professional_signature_date || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `LIC 602A - ${f.resident_name || "New"}`, "medical_assessment", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-blue-600 to-indigo-700" icon={Stethoscope} iconBg="bg-blue-500"
        title="LIC 602A — Medical Assessment" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <ImportantNotice color="red">NOTE TO LICENSED MEDICAL PROFESSIONAL: These facilities are licensed to provide non-medical care and supervision. THESE FACILITIES CANNOT PROVIDE SKILLED NURSING CARE.</ImportantNotice>

            <SectionCard number="I" icon={Stethoscope} iconColor="bg-blue-500" title="Facility Information">
              <div className="grid grid-cols-2 gap-4">
                {[["facility_name","Facility Name"],["facility_contact","Contact Name"],["facility_phone","Phone"],["facility_email","Email"],["facility_address","Address"],["facility_city","City"],["facility_zip","ZIP"]].map(([field,label]) => (
                  <div key={field} className={field==="facility_name"||field==="facility_address"?"col-span-2":""}>
                    <Label className="text-xs text-gray-600">{label}</Label>
                    <Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="II" iconColor="bg-blue-500" title="Resident Information">
              <div className="grid grid-cols-2 gap-4">
                {[["resident_name","Resident Name"],["resident_dob","Date of Birth"],["resident_age","Age"],["resident_address","Address"],["resident_city","City"],["resident_zip","ZIP"]].map(([field,label]) => (
                  <div key={field} className={field==="resident_name"||field==="resident_address"?"col-span-2":""}>
                    <Label className="text-xs text-gray-600">{label}</Label>
                    <Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field==="resident_dob"?"date":"text"} />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="III" iconColor="bg-blue-500" title="Authorization for Release of Medical Information">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Signature</Label><Input value={f.authorization_signature} onChange={e => set("authorization_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name" /></div>
                <div><Label className="text-xs text-gray-600">Date</Label><Input type="date" value={f.authorization_date} onChange={e => set("authorization_date",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>

            <SectionCard number="IV" iconColor="bg-blue-500" title="Exam Information">
              <div className="grid grid-cols-5 gap-4">
                {[["exam_date","Exam Date","date"],["gender","Gender","text"],["height","Height","text"],["weight","Weight","text"],["blood_pressure","Blood Pressure","text"]].map(([field,label,type]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input type={type} value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" /></div>
                ))}
              </div>
            </SectionCard>

            {[["diagnoses","Diagnoses",true],["cognitive","Cognitive Conditions",false],["infectious","Infectious Diseases",false],["contagious","Contagious Diseases",false],["allergies","Allergies",false]].map(([prefix,label]) => (
              <SectionCard key={prefix} number="—" iconColor="bg-blue-500" title={label}>
                <div><Label className="text-xs text-gray-600">Present?</Label><YesNoRadio field={`${prefix}_yn`} value={f[`${prefix}_yn`]} onChange={set} /></div>
                {f[`${prefix}_yn`] === true && (
                  <div><Label className="text-xs text-gray-600">Description</Label><Textarea value={f[`${prefix}_description`]} onChange={e => set(`${prefix}_description`,e.target.value)} className="mt-1 text-sm" rows={2} /></div>
                )}
              </SectionCard>
            ))}

            <SectionCard number="TB" iconColor="bg-blue-500" title="Tuberculosis Test">
              <div className="grid grid-cols-2 gap-4">
                {[["tb_test_given","Date Given","date"],["tb_test_read","Date Read","date"],["tb_test_type","Test Type","text"],["tb_test_results","Results","text"]].map(([field,label,type]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input type={type} value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" /></div>
                ))}
              </div>
              <div><Label className="text-xs text-gray-600">Action Taken</Label><Textarea value={f.tb_action_taken} onChange={e => set("tb_action_taken",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
            </SectionCard>

            <SectionCard number="1" iconColor="bg-blue-500" title="Overall Physical Health">
              <div>
                <Label className="text-xs text-gray-600">Overall Rating</Label>
                <div className="flex gap-4 mt-2">{["Good","Fair","Poor"].map(o => <label key={o} className="flex items-center gap-2"><input type="radio" checked={f.overall_physical_health===o} onChange={() => set("overall_physical_health",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div className="border rounded-lg overflow-hidden mt-3">
                <div className="grid grid-cols-12 gap-2 p-2 bg-gray-100 text-xs font-semibold text-gray-600">
                  <div className="col-span-3">Condition</div><div className="col-span-2">Yes/No</div><div className="col-span-3">Assistive Device</div><div className="col-span-4">Explain</div>
                </div>
                {PHYSICAL_HEALTH_ROWS.map(([key, label]) => renderRow(key, label))}
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-blue-500" title="Capacity for Self-Care">
              <div className="border rounded-lg overflow-hidden">
                <div className="grid grid-cols-12 gap-2 p-2 bg-gray-100 text-xs font-semibold text-gray-600">
                  <div className="col-span-5">Ability</div><div className="col-span-2">Yes/No</div><div className="col-span-5">Explain</div>
                </div>
                {SELF_CARE_ROWS.map(([key, label]) => renderSelfCareRow(key, label))}
              </div>
            </SectionCard>

            <SectionCard number="3" iconColor="bg-blue-500" title="Overall Mental Health">
              <div><Label className="text-xs text-gray-600">Overall Rating</Label>
                <div className="flex gap-4 mt-2">{["Good","Fair","Poor"].map(o => <label key={o} className="flex items-center gap-2"><input type="radio" checked={f.overall_mental_health===o} onChange={() => set("overall_mental_health",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              <div className="border rounded-lg overflow-hidden mt-3">
                {MENTAL_HEALTH_ROWS.map(([key, label]) => renderSelfCareRow(key, label))}
              </div>
            </SectionCard>

            <SectionCard number="4" iconColor="bg-blue-500" title="Behavioral Expressions">
              <div className="border rounded-lg overflow-hidden">
                {BEHAVIORAL_ROWS.map(([key, label]) => renderSelfCareRow(key, label))}
              </div>
            </SectionCard>

            <SectionCard number="5" iconColor="bg-blue-500" title="Access to Items">
              <p className="text-xs text-gray-500 mb-3">Would safety be at risk if resident had access to...</p>
              {[["access_personal_care","Personal care items"],["access_disinfectants","Disinfectants"],["access_nutritional","Nutritional supplements"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><YesNoRadio field={field} value={f[field]} onChange={set} /></div>
              ))}
              <p className="text-xs text-gray-500 mt-3 mb-2">Requires supervision when in proximity to...</p>
              {[["proximity_ranges","Ranges/Ovens"],["proximity_fishponds","Fishponds/Pools"],["proximity_birdbaths","Birdbaths/Fountains"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><YesNoRadio field={field} value={f[field]} onChange={set} /></div>
              ))}
            </SectionCard>

            <SectionCard number="6" iconColor="bg-blue-500" title="Medication Management">
              <div className="border rounded-lg overflow-hidden">
                <div className="grid grid-cols-12 gap-2 p-2 bg-gray-100 text-xs font-semibold text-gray-600">
                  <div className="col-span-4">Ability</div><div className="col-span-4">Yes/No/N/A</div><div className="col-span-4">Explain</div>
                </div>
                {MEDICATION_ROWS.map(([key, label]) => renderMedRow(key, label))}
              </div>
            </SectionCard>

            <SectionCard number="AMB" iconColor="bg-green-500" title="Ambulatory Status">
              <div className="bg-green-50 border border-green-200 rounded-lg p-4 space-y-4">
                <div><Label className="text-xs text-gray-600">Able to Transfer Independently?</Label><YesNoRadio field="able_transfer_independently" value={f.able_transfer_independently} onChange={set} /></div>
                <div><Label className="text-xs text-gray-600">Fire Clearance Status</Label>
                  <div className="flex gap-4 mt-2">{["Ambulatory","Nonambulatory","Bedridden"].map(o => <label key={o} className="flex items-center gap-2"><input type="radio" checked={f.fire_clearance_status===o} onChange={() => set("fire_clearance_status",o)} /><span className="text-sm">{o}</span></label>)}</div>
                </div>
                {f.fire_clearance_status === "Nonambulatory" && (
                  <div><Label className="text-xs">Based On</Label>
                    <div className="flex gap-4 mt-2">{["Physical","Mental","Both"].map(o => <label key={o} className="flex items-center gap-2"><input type="radio" checked={f.nonambulatory_based_on===o} onChange={() => set("nonambulatory_based_on",o)} /><span className="text-sm">{o}</span></label>)}</div>
                  </div>
                )}
                {f.fire_clearance_status === "Bedridden" && (
                  <div className="space-y-3">
                    {[["bedridden_illness","Due to illness"],["bedridden_surgery","Due to surgery"],["bedridden_other","Other reason"]].map(([field,label]) => (
                      <div key={field}><label className="flex items-center gap-2"><Checkbox checked={!!f[field]} onCheckedChange={v => set(field,v)} /><span className="text-sm">{label}</span></label>
                      {f[field] && <Input placeholder="Description..." value={f[`${field}_desc`]||""} onChange={e => set(`${field}_desc`,e.target.value)} className="mt-1 text-sm" />}</div>
                    ))}
                    <div className="grid grid-cols-2 gap-4">
                      <div><Label className="text-xs">Duration (days)</Label><Input type="number" value={f.bedridden_days} onChange={e => set("bedridden_days",e.target.value)} className="mt-1 text-sm" /></div>
                      <div><Label className="text-xs">Estimated Recovery Date</Label><Input type="date" value={f.bedridden_estimated_date} onChange={e => set("bedridden_estimated_date",e.target.value)} className="mt-1 text-sm" /></div>
                    </div>
                  </div>
                )}
                <div><Label className="text-xs text-gray-600">Hospice Care?</Label><YesNoRadio field="hospice_care" value={f.hospice_care} onChange={set} /></div>
                {f.hospice_care === true && <div><Label className="text-xs">Terminal Illness</Label><Input value={f.hospice_terminal_illness} onChange={e => set("hospice_terminal_illness",e.target.value)} className="mt-1 text-sm" /></div>}
              </div>
            </SectionCard>

            <SectionCard number="V" iconColor="bg-blue-500" title="Licensed Medical Professional">
              <Textarea placeholder="Name and address of medical professional..." value={f.professional_name_address} onChange={e => set("professional_name_address",e.target.value)} className="text-sm" rows={3} />
              <div className="grid grid-cols-2 gap-4">
                {[["professional_phone","Phone"],["professional_email","Email"],["professional_length_of_care","Length of Care"],["professional_signature","Signature (type name)"],["professional_signature_date","Signature Date"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field.includes("date")?"date":"text"} /></div>
                ))}
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">LIC 602A Progress</h3>
                <SummaryField label="Resident" value={f.resident_name} />
                <SummaryField label="Exam Date" value={f.exam_date} />
                <SummaryField label="Provider Signature" value={f.professional_signature} />
                <div className="space-y-2 pt-2 border-t text-xs">
                  {[["Facility Info", !!f.facility_name],["Resident Info", !!f.resident_name],["Exam Data", !!f.exam_date],["Provider Signed", !!f.professional_signature]].map(([label, done]) => (
                    <div key={label} className="flex items-center gap-2">
                      <span className={done ? "text-green-500" : "text-gray-300"}>{done ? "✓" : "○"}</span>
                      <span className={done ? "text-gray-800" : "text-gray-400"}>{label}</span>
                    </div>
                  ))}
                </div>
                <Button variant="outline" size="sm" className="w-full text-blue-700 border-blue-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="LIC 602A Medical Assessment" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}