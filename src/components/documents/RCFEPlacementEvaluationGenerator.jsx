import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { ClipboardList, Camera } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import SignedImage from "@/components/ui/SignedImage";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, YesNoRadio, useGeneratorActions } from "./GeneratorShell";

const ans = (v) => v === true ? "Yes" : v === false ? "No" : "[Not Answered]";

export default function RCFEPlacementEvaluationGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    client_name:"", date_of_birth:"", age:"", evaluation_date:"", evaluator_name:"",
    location_appropriate:null, location_match_explanation:"", location_concerns:"",
    room_type:null, room_move_in_ready:null, room_not_ready_explanation:"",
    room_furnished:null, room_bedridden_appropriate:null, hospice_waiver:null,
    primary_caregiver:"", caregivers_on_shift:"", administrator_name:"",
    staff_strengths:"", staff_weaknesses:"",
    location_awol_proof:null, security_explanation:"", environment_safe:null,
    behavioral_risks_other_residents:null, behavioral_risks_explanation:"",
    best_option:null, evaluator_comments:"", evaluator_signature:"",
    photo_url:"", photo_date_taken:"", photo_submitted_by:"",
    ...init,
  });
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const set = (field, val) => setF(p => ({ ...p, [field]: val }));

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

  const generateContent = () => `RCFE PLACEMENT EVALUATION
════════════════════════════════════════════

SECTION 1: CLIENT OVERVIEW
Client Name: ${f.client_name || "[Not Provided]"}
Date of Birth: ${f.date_of_birth || "[Not Provided]"}
Age: ${f.age || "[Not Provided]"}
Evaluation Date: ${f.evaluation_date || "[Not Provided]"}
Evaluator: ${f.evaluator_name || "[Not Provided]"}

SECTION 2: SUITABILITY OF RCFE LOCATION
Location Appropriate: ${ans(f.location_appropriate)}${f.location_appropriate === true ? `\n  Match Explanation: ${f.location_match_explanation}` : ""}${f.location_appropriate === false ? `\n  Concerns: ${f.location_concerns}` : ""}

SECTION 3: ROOM SETUP
Room Type: ${f.room_type || "[Not Selected]"}
Move-in Ready: ${ans(f.room_move_in_ready)}${f.room_move_in_ready === false ? `\n  Explanation: ${f.room_not_ready_explanation}` : ""}
Room Furnished: ${ans(f.room_furnished)}
Bedridden-Appropriate Room: ${ans(f.room_bedridden_appropriate)}
Hospice Waiver: ${ans(f.hospice_waiver)}

SECTION 4: STAFF INFORMATION
Primary Caregiver: ${f.primary_caregiver || "[Not Provided]"}
Caregivers on Shift: ${f.caregivers_on_shift || "[Not Provided]"}
Administrator: ${f.administrator_name || "[Not Provided]"}
Staff Strengths: ${f.staff_strengths || "[Not Provided]"}
Staff Weaknesses / Areas for Improvement: ${f.staff_weaknesses || "[Not Provided]"}

SECTION 5: SAFETY & AWOL RISK
AWOL-Proof Location: ${ans(f.location_awol_proof)}
Security: ${f.security_explanation || "[Not Provided]"}
Environment Safe: ${ans(f.environment_safe)}
Behavioral Risks to Other Residents: ${ans(f.behavioral_risks_other_residents)}${f.behavioral_risks_other_residents === true ? `\n  Explanation: ${f.behavioral_risks_explanation}` : ""}

SECTION 6: FINAL PLACEMENT EVALUATION
Best Option for Client: ${f.best_option === true ? "Yes — Highly Suitable" : f.best_option === false ? "No — Alternatives Recommended" : "[Not Answered]"}
Evaluator Comments: ${f.evaluator_comments || "[Not Provided]"}
Evaluator Signature: ${f.evaluator_signature || "[Not Signed]"}

SECTION 7: PHOTO DOCUMENTATION
Photo: ${f.photo_url ? "Uploaded" : "[Not Provided]"}
Date Taken: ${f.photo_date_taken || "[Not Provided]"}
Submitted By: ${f.photo_submitted_by || "[Not Provided]"}`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `RCFE Evaluation - ${f.client_name || "New"}`, "rcfe_placement", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-indigo-600 to-blue-700" icon={ClipboardList} iconBg="bg-indigo-500"
        title="RCFE Placement Evaluation" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <SectionCard number="1" icon={ClipboardList} iconColor="bg-indigo-500" title="Client Overview">
              <div className="grid grid-cols-2 gap-4">
                {[["client_name","Client Name"],["date_of_birth","Date of Birth"],["age","Age"],["evaluation_date","Evaluation Date"],["evaluator_name","Evaluator Name"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1" type={field.includes("date")?"date":"text"} /></div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-indigo-500" title="Suitability of RCFE Location">
              <div><Label className="text-xs text-gray-600">Location Appropriate?</Label><YesNoRadio field="location_appropriate" value={f.location_appropriate} onChange={set} /></div>
              {f.location_appropriate === true && <div><Label className="text-xs">Match Explanation</Label><Textarea value={f.location_match_explanation} onChange={e => set("location_match_explanation",e.target.value)} className="mt-1 text-sm" rows={3} /></div>}
              {f.location_appropriate === false && <div><Label className="text-xs">Concerns</Label><Textarea value={f.location_concerns} onChange={e => set("location_concerns",e.target.value)} className="mt-1 text-sm" rows={3} /></div>}
            </SectionCard>

            <SectionCard number="3" iconColor="bg-indigo-500" title="Room Setup">
              <div>
                <Label className="text-xs text-gray-600">Room Type</Label>
                <div className="flex gap-4 mt-2">{["Private","Semi-Private"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.room_type===o} onChange={() => set("room_type",o)} /><span className="text-sm">{o}</span></label>)}</div>
              </div>
              {[["room_move_in_ready","Move-in Ready?"],["room_furnished","Room Furnished?"],["room_bedridden_appropriate","Bedridden-Appropriate?"],["hospice_waiver","Hospice Waiver Available?"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><YesNoRadio field={field} value={f[field]} onChange={set} /></div>
              ))}
              {f.room_move_in_ready === false && <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3"><Textarea placeholder="Why is room not ready?" value={f.room_not_ready_explanation} onChange={e => set("room_not_ready_explanation",e.target.value)} rows={2} className="text-sm" /></div>}
            </SectionCard>

            <SectionCard number="4" iconColor="bg-indigo-500" title="Staff Information">
              <div className="grid grid-cols-2 gap-4">
                {[["primary_caregiver","Primary Caregiver"],["caregivers_on_shift","Caregivers on Shift"],["administrator_name","Administrator Name"]].map(([field,label]) => (
                  <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" type={field==="caregivers_on_shift"?"number":"text"} /></div>
                ))}
              </div>
              {[["staff_strengths","Staff Strengths"],["staff_weaknesses","Staff Weaknesses / Areas for Improvement"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Textarea value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" rows={3} /></div>
              ))}
            </SectionCard>

            <SectionCard number="5" iconColor="bg-indigo-500" title="Safety & AWOL Risk Considerations">
              <div><Label className="text-xs text-gray-600">AWOL-Proof Location?</Label><YesNoRadio field="location_awol_proof" value={f.location_awol_proof} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Security Details</Label><Textarea value={f.security_explanation} onChange={e => set("security_explanation",e.target.value)} className="mt-1 text-sm" rows={2} /></div>
              <div><Label className="text-xs text-gray-600">Environment Safe?</Label><YesNoRadio field="environment_safe" value={f.environment_safe} onChange={set} /></div>
              <div><Label className="text-xs text-gray-600">Behavioral Risks to Other Residents?</Label><YesNoRadio field="behavioral_risks_other_residents" value={f.behavioral_risks_other_residents} onChange={set} /></div>
              {f.behavioral_risks_other_residents === true && <div><Textarea placeholder="Explain behavioral risks..." value={f.behavioral_risks_explanation} onChange={e => set("behavioral_risks_explanation",e.target.value)} className="mt-1 text-sm" rows={2} /></div>}
            </SectionCard>

            <SectionCard number="6" iconColor="bg-indigo-500" title="Final Placement Evaluation">
              <div>
                <Label className="text-xs text-gray-600">Best Option for Client?</Label>
                <YesNoRadio field="best_option" value={f.best_option} onChange={set} labelYes="Yes — Highly Suitable" labelNo="No — Alternatives Recommended" />
              </div>
              <div><Label className="text-xs text-gray-600">Evaluator Comments</Label><Textarea value={f.evaluator_comments} onChange={e => set("evaluator_comments",e.target.value)} className="mt-1 text-sm" rows={4} /></div>
              <div><Label className="text-xs text-gray-600">Evaluator Signature</Label><Input value={f.evaluator_signature} onChange={e => set("evaluator_signature",e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
            </SectionCard>

            <SectionCard number="7" iconColor="bg-indigo-500" title="Photo Submission">
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center">
                {f.photo_url ? (
                  <div className="space-y-3"><SignedImage src={f.photo_url} alt="Client" className="max-w-xs mx-auto rounded-lg shadow-md" /><p className="text-sm text-green-600 font-medium">Photo uploaded</p><label className="cursor-pointer inline-block"><Button variant="outline" size="sm" asChild><span>Change Photo</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} /></label></div>
                ) : (
                  <label className="cursor-pointer block"><Camera className="w-12 h-12 mx-auto text-gray-400 mb-2" /><p className="text-sm text-gray-600 mb-2">Upload a current client photo</p><Button variant="outline" size="sm" asChild><span>{isUploadingPhoto ? "Uploading..." : "Upload Photo"}</span></Button><input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} disabled={isUploadingPhoto} /></label>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4 mt-3">
                <div><Label className="text-xs text-gray-600">Date Taken</Label><Input type="date" value={f.photo_date_taken} onChange={e => set("photo_date_taken",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Submitted By</Label><Input value={f.photo_submitted_by} onChange={e => set("photo_submitted_by",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-indigo-50 to-blue-50 border-indigo-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Evaluation Status</h3>
                <SummaryField label="Client" value={f.client_name} />
                <SummaryField label="Evaluation Date" value={f.evaluation_date} />
                <SummaryField label="Evaluator" value={f.evaluator_name} />
                {f.best_option !== null && (
                  <div className={`p-3 rounded-lg text-sm font-semibold text-center ${f.best_option ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                    {f.best_option ? "✓ Highly Suitable" : "✗ Alternative Options Recommended"}
                  </div>
                )}
                <Button variant="outline" size="sm" className="w-full text-indigo-700 border-indigo-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="RCFE Placement Evaluation" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}