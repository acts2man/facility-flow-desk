import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { FileCheck } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

const SERVICES_NEEDED = [
  ["sn_help_transferring", "Help transferring in and out of bed and dressing"],
  ["sn_help_bathing", "Help with bathing, hair care, personal hygiene"],
  ["sn_own_laundry", "Does client desire/capable of doing own laundry"],
  ["sn_help_moving", "Help with moving about the facility"],
  ["sn_help_eating", "Help with eating (adaptive devices)"],
  ["sn_special_diet", "Special diet/observation of food intake"],
  ["sn_toileting", "Toileting assistance"],
  ["sn_continence", "Continence, bowel or bladder control; assistive devices"],
  ["sn_help_medication", "Help with medication"],
  ["sn_special_observation", "Needs special observation/night supervision (confusion, wandering)"],
  ["sn_help_cash", "Help managing own cash resources"],
  ["sn_help_activities", "Help participating in activity programs"],
  ["sn_special_medical", "Special medical attention"],
  ["sn_incidental_health", "Assistance in incidental health and medical care"],
  ["sn_other", "Other services needed"],
];

export default function PreplacementAppraisalGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    applicant_name:"", age:"",
    health_condition:"", physical_disabilities:"", mental_condition:"", health_history:"", social_factors:"",
    bed_status:null, bed_status_comment:"",
    tb_family_history:null, tb_test_date:"", tb_test_result:null, tb_action_taken:"", tb_recent_exposure:null, tb_exposure_details:"",
    ambulatory_status:null,
    can_walk_without_assistance:null, can_follow_evacuation_instructions:null,
    can_use_evacuation_routes:null, can_evacuate_quickly:null,
    fc_active_no_help:null, fc_difficulty_stairs:null, fc_uses_brace_crutch:null,
    fc_feeble_slow:null, fc_uses_walker:null, fc_walker_unassisted:null,
    fc_uses_wheelchair:null, fc_wheelchair_unassisted:null,
    fc_requires_grab_bars:null, fc_other:null, fc_other_description:"",
    ...SERVICES_NEEDED.reduce((acc, [k]) => ({ ...acc, [k]: null, [`${k}_explanation`]: "" }), {}),
    additional_info:null, additional_info_notes:"",
    no_skilled_nursing_needed: true,
    applicant_signature:"", applicant_signature_date:"",
    licensee_signature:"", licensee_signature_date:"",
    ...init,
  });
  const set = (field, val) => setF(p => ({ ...p, [field]: val }));

  const generateContent = () => `LIC 603 — PREPLACEMENT APPRAISAL
(California Department of Social Services)
════════════════════════════════════════════

APPLICANT INFORMATION
Name: ${f.applicant_name || "[Not Provided]"} | Age: ${f.age || "[Not Provided]"}

HEALTH CONDITION
${f.health_condition || "[Not Provided]"}

PHYSICAL DISABILITIES
${f.physical_disabilities || "[Not Provided]"}

MENTAL CONDITION
${f.mental_condition || "[Not Provided]"}

HEALTH HISTORY (Last 5 Years)
${f.health_history || "[Not Provided]"}

SOCIAL FACTORS
${f.social_factors || "[Not Provided]"}

BED STATUS
${f.bed_status === "out_of_bed_all_day" ? "Out of bed all day" : f.bed_status === "in_bed_most_time" ? "In bed all or most of the time" : f.bed_status === "in_bed_part_time" ? "In bed part of the time" : "[Not Selected]"}
${f.bed_status_comment ? `Comment: ${f.bed_status_comment}` : ""}

TUBERCULOSIS INFORMATION
Family History of TB: ${ans(f.tb_family_history)}
TB Test Date: ${f.tb_test_date || "[Not Provided]"} | Result: ${f.tb_test_result || "[Not Answered]"}${f.tb_test_result === "Positive" ? `\nAction Taken: ${f.tb_action_taken}` : ""}
Recent TB Exposure: ${ans(f.tb_recent_exposure)}${f.tb_recent_exposure === true ? `\nExposure Details: ${f.tb_exposure_details}` : ""}

AMBULATORY STATUS
${f.ambulatory_status === "ambulatory" ? "AMBULATORY" : f.ambulatory_status === "nonambulatory" ? "NON-AMBULATORY" : "[Not Selected]"}
Can Walk Without Assistance: ${ans(f.can_walk_without_assistance)}
Can Follow Evacuation Instructions: ${ans(f.can_follow_evacuation_instructions)}
Can Use Evacuation Routes: ${ans(f.can_use_evacuation_routes)}
Can Evacuate Quickly: ${ans(f.can_evacuate_quickly)}

FUNCTIONAL CAPABILITIES
Active, requires no personal help: ${ans(f.fc_active_no_help)}
Active, difficulty with stairs: ${ans(f.fc_difficulty_stairs)}
Uses brace or crutch: ${ans(f.fc_uses_brace_crutch)}
Feeble or slow: ${ans(f.fc_feeble_slow)}
Uses walker: ${ans(f.fc_uses_walker)}${f.fc_uses_walker === true ? `\n  Can get in/out unassisted: ${f.fc_walker_unassisted || "[Not Answered]"}` : ""}
Uses wheelchair: ${ans(f.fc_uses_wheelchair)}
Requires grab bars: ${ans(f.fc_requires_grab_bars)}
Other: ${ans(f.fc_other)}${f.fc_other === true ? `\n  Description: ${f.fc_other_description}` : ""}

SERVICES NEEDED
${SERVICES_NEEDED.map(([k, label]) => `${label}: ${ans(f[k])}${f[k] === true && f[`${k}_explanation`] ? `\n  Details: ${f[`${k}_explanation`]}` : ""}`).join("\n")}

ADDITIONAL INFORMATION
${f.additional_info === true ? f.additional_info_notes || "[Not Provided]" : "None"}

STATEMENT
${f.no_skilled_nursing_needed ? "☑ To the best of my knowledge; I do not need skilled nursing care." : "☐ To the best of my knowledge; I do not need skilled nursing care."}

SIGNATURES
Applicant: ${f.applicant_signature || "[Not Signed]"} | Date: ${f.applicant_signature_date || "[Not Provided]"}
Licensee: ${f.licensee_signature || "[Not Signed]"} | Date: ${f.licensee_signature_date || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `LIC 603 - ${f.applicant_name || "New"}`, "preplacement_appraisal", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-blue-600 to-indigo-700" icon={FileCheck} iconBg="bg-blue-500"
        title="LIC 603 — Preplacement Appraisal" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <ImportantNotice color="blue">NOTE: This information may be obtained from the applicant, or his/her authorized representative. This form is not a substitute for the Physician's Report (LIC 602).</ImportantNotice>

            <SectionCard number="1" icon={FileCheck} iconColor="bg-blue-500" title="Applicant Information">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Applicant Name</Label><Input value={f.applicant_name} onChange={e => set("applicant_name",e.target.value)} className="mt-1" /></div>
                <div><Label className="text-xs text-gray-600">Age</Label><Input type="number" value={f.age} onChange={e => set("age",e.target.value)} className="mt-1" /></div>
              </div>
            </SectionCard>

            {[["health_condition","Health Condition","Overall health condition including dietary limitations",4],
              ["physical_disabilities","Physical Disabilities","Vision, hearing, speech limitations",3],
              ["mental_condition","Mental Condition","Confusion, forgetfulness, social participation",3],
              ["health_history","Health History (Last 5 Years)","Medications, illnesses, surgeries, hospitalizations",6],
              ["social_factors","Social Factors","Likes/dislikes, interests, activities",3]].map(([field,title,placeholder,rows],i) => (
              <SectionCard key={field} number={i+2} iconColor="bg-blue-500" title={title}>
                <Textarea placeholder={placeholder} value={f[field]} onChange={e => set(field,e.target.value)} className="text-sm" rows={rows} />
              </SectionCard>
            ))}

            <SectionCard number="7" iconColor="bg-blue-500" title="Bed Status">
              <div className="space-y-2">
                {[["out_of_bed_all_day","Out of bed all day"],["in_bed_most_time","In bed all or most of the time"],["in_bed_part_time","In bed part of the time"]].map(([val,label]) => (
                  <label key={val} className="flex items-center gap-3 cursor-pointer p-2 rounded hover:bg-gray-50">
                    <input type="radio" checked={f.bed_status===val} onChange={() => set("bed_status",val)} className="accent-blue-600" />
                    <span className="text-sm">{label}</span>
                  </label>
                ))}
              </div>
              <Textarea placeholder="Comment..." value={f.bed_status_comment} onChange={e => set("bed_status_comment",e.target.value)} className="mt-2 text-sm" rows={2} />
            </SectionCard>

            <SectionCard number="8" iconColor="bg-blue-500" title="Tuberculosis Information">
              <div><Label className="text-xs text-gray-600">Family History of TB?</Label><YesNoRadio field="tb_family_history" value={f.tb_family_history} onChange={set} /></div>
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">TB Test Date</Label><Input type="date" value={f.tb_test_date} onChange={e => set("tb_test_date",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">TB Test Result</Label>
                  <div className="flex gap-4 mt-2">{["Positive","Negative"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.tb_test_result===o} onChange={() => set("tb_test_result",o)} /><span className="text-sm">{o}</span></label>)}</div>
                </div>
              </div>
              {f.tb_test_result === "Positive" && <div><Label className="text-xs">Action Taken</Label><Textarea value={f.tb_action_taken} onChange={e => set("tb_action_taken",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
              <div><Label className="text-xs text-gray-600">Recent TB Exposure?</Label><YesNoRadio field="tb_recent_exposure" value={f.tb_recent_exposure} onChange={set} /></div>
              {f.tb_recent_exposure === true && <div><Textarea placeholder="Exposure details..." value={f.tb_exposure_details} onChange={e => set("tb_exposure_details",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
            </SectionCard>

            <SectionCard number="9" iconColor="bg-blue-500" title="Ambulatory Status">
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm text-blue-800 mb-3">
                <strong>Ambulatory</strong> — able to leave a building without physical assistance in case of emergency.
              </div>
              <div className="flex gap-6">
                {["ambulatory","nonambulatory"].map(v => <label key={v} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.ambulatory_status===v} onChange={() => set("ambulatory_status",v)} /><span className="text-sm capitalize">{v}</span></label>)}
              </div>
              <div className="mt-4 space-y-2">
                {[["can_walk_without_assistance","Can walk without assistance"],["can_follow_evacuation_instructions","Can follow evacuation instructions"],["can_use_evacuation_routes","Can use evacuation routes"],["can_evacuate_quickly","Can evacuate quickly"]].map(([field,label]) => (
                  <div key={field} className="flex items-center justify-between p-2 bg-gray-50 rounded">
                    <span className="text-sm">{label}</span>
                    <YesNoRadio field={field} value={f[field]} onChange={set} />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="10" iconColor="bg-blue-500" title="Functional Capabilities">
              <p className="text-xs text-gray-500 mb-3">Check all items that apply:</p>
              <div className="space-y-2">
                {[["fc_active_no_help","Active, requires no personal help"],["fc_difficulty_stairs","Active, but has difficulty with stairs"],["fc_uses_brace_crutch","Uses brace or crutch"],["fc_feeble_slow","Feeble or slow"],["fc_uses_walker","Uses walker"],["fc_uses_wheelchair","Uses wheelchair"],["fc_requires_grab_bars","Requires grab bars in bathroom"],["fc_other","Other"]].map(([field,label]) => (
                  <div key={field}>
                    <div className="flex items-center justify-between p-2 bg-gray-50 rounded">
                      <span className="text-sm">{label}</span>
                      <YesNoRadio field={field} value={f[field]} onChange={set} />
                    </div>
                    {field === "fc_other" && f.fc_other === true && <Textarea placeholder="Describe..." value={f.fc_other_description} onChange={e => set("fc_other_description",e.target.value)} className="mt-1 text-sm" rows={2} />}
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="11" iconColor="bg-blue-500" title="Services Needed">
              <p className="text-xs text-gray-500 mb-3">Check items and explain:</p>
              <div className="space-y-3">
                {SERVICES_NEEDED.map(([key, label]) => (
                  <div key={key}>
                    <div className="flex items-center justify-between p-2 bg-gray-50 rounded">
                      <span className="text-sm flex-1 pr-4">{label}</span>
                      <YesNoRadio field={key} value={f[key]} onChange={set} />
                    </div>
                    {f[key] === true && <Input placeholder="Explanation..." value={f[`${key}_explanation`]} onChange={e => set(`${key}_explanation`,e.target.value)} className="mt-1 text-sm" />}
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="12" iconColor="bg-blue-500" title="Additional Information">
              <div><Label className="text-xs text-gray-600">Additional information to provide?</Label><YesNoRadio field="additional_info" value={f.additional_info} onChange={set} /></div>
              {f.additional_info === true && <Textarea value={f.additional_info_notes} onChange={e => set("additional_info_notes",e.target.value)} className="mt-2 text-sm" rows={4} />}
            </SectionCard>

            <SectionCard number="13" iconColor="bg-blue-500" title="Statement & Signatures">
              <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
                <Checkbox checked={!!f.no_skilled_nursing_needed} onCheckedChange={v => set("no_skilled_nursing_needed",v)} />
                <span className="text-sm">To the best of my knowledge; I do not need skilled nursing care.</span>
              </div>
              <div className="grid grid-cols-2 gap-6 mt-4">
                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-gray-600">APPLICANT</Label>
                  <div><Label className="text-xs">Signature</Label><Input value={f.applicant_signature} onChange={e => set("applicant_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
                  <div><Label className="text-xs">Date</Label><Input type="date" value={f.applicant_signature_date} onChange={e => set("applicant_signature_date",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-semibold text-gray-600">LICENSEE</Label>
                  <div><Label className="text-xs">Signature</Label><Input value={f.licensee_signature} onChange={e => set("licensee_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
                  <div><Label className="text-xs">Date</Label><Input type="date" value={f.licensee_signature_date} onChange={e => set("licensee_signature_date",e.target.value)} className="mt-1 text-sm" /></div>
                </div>
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">LIC 603 Summary</h3>
                <SummaryField label="Applicant" value={f.applicant_name} />
                <SummaryField label="Age" value={f.age} />
                <SummaryField label="Ambulatory Status" value={f.ambulatory_status} />
                <SummaryField label="TB Test Result" value={f.tb_test_result} />
                <Button variant="outline" size="sm" className="w-full text-blue-700 border-blue-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="LIC 603 Preplacement Appraisal" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}