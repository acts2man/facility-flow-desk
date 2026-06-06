import React, { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DollarSign, Trash2, Plus, ArrowLeft, Copy, Download, Printer, Save } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, useGeneratorActions } from "./GeneratorShell";

const DEFAULT_BASIC = [
  "Private or shared accommodations",
  "Assistance with activities of daily living (ADLs), including bathing, dressing, and grooming",
  "Medication management and administration",
  "Nutritious meals and daily housekeeping",
  "Socialization opportunities and structured daily activities",
  "Support with establishing connections to primary care providers and community resources",
];
const DEFAULT_MEDICAL = [
  "Encephalopathy — altered mental status requiring close behavioral monitoring and redirection",
  "Atrial Fibrillation (AFIB) — cardiac rhythm monitoring and medication adherence",
  "Non-ST-Elevation Myocardial Infarction (NSTEMI) — post-cardiac event monitoring",
  "Coronary Artery Disease (CAD) — ongoing cardiovascular care support",
  "Heart Failure with Reduced Ejection Fraction (HFrEF) — fluid balance monitoring",
  "Hydrocephalus — neurological monitoring and safety supervision",
  "Subarachnoid Hemorrhage — neurological status monitoring",
  "Hypertension (HTN) — blood pressure monitoring and medication management",
  "Diabetes Mellitus (DM) — blood glucose monitoring and insulin management",
  "Hypocalcemia — calcium level monitoring and supplementation coordination",
  "Hypothyroidism — thyroid medication management and monitoring",
  "Ductal Carcinoma — oncology follow-up coordination and symptom management",
  "Tobacco Use — cessation support and behavioral monitoring",
  "Behavioral complexities — requiring specialized staff interventions and de-escalation",
];
const DEFAULT_MED_MGMT = [
  "Complex medication regimen requiring careful management and administration",
  "Heart-healthy diet supervision and nutritional monitoring",
  "Allergy management and coordination with healthcare providers",
];
const DEFAULT_PSYCHO = [
  "Cannabis use requiring behavioral monitoring and documentation",
  "Post-encephalopathy behavioral changes requiring specialized behavioral interventions",
];
const DEFAULT_FUNCTIONAL = [
  "High fall risk requiring continuous supervision and fall prevention protocols",
  "Assistance with all activities of daily living (ADLs) including bathing, dressing, and mobility",
  "Nursing oversight and coordination with healthcare providers for ongoing medical management",
];

export default function RateJustificationGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [formData, setFormData] = useState({
    date: new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    facility_name: "",
    facility_address: "",
    facility_city_state_zip: "",
    resident_name: "",
    base_rate: "5000",
    basic_services: [...DEFAULT_BASIC],
    additional_rate: "3000",
    medical_complexity_items: [...DEFAULT_MEDICAL],
    medication_management_items: [...DEFAULT_MED_MGMT],
    psychosocial_items: [...DEFAULT_PSYCHO],
    functional_needs_items: [...DEFAULT_FUNCTIONAL],
    transportation_cost: "150",
    incontinence_cost: "150",
    facility_email: "Billing@sacseniorcarecrm.com",
    ...init,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "list-recent"],
    queryFn: () => base44.entities.Resident.list("-created_date", 200),
  });

  const set = (field, val) => setFormData(p => ({ ...p, [field]: val }));
  const setArr = (field, idx, val) => setFormData(p => ({ ...p, [field]: p[field].map((v, i) => i === idx ? val : v) }));
  const addArr = (field) => setFormData(p => ({ ...p, [field]: [...p[field], ""] }));
  const removeArr = (field, idx) => setFormData(p => ({ ...p, [field]: p[field].filter((_, i) => i !== idx) }));

  const totalRate = (parseFloat(formData.base_rate) || 0) + (parseFloat(formData.additional_rate) || 0);

  const generateContent = () => {
    return `Resident Cost Breakdown/Justification

${formData.date}

${formData.facility_name || "[Facility Name]"}
${formData.facility_address || "[Address]"}
${formData.facility_city_state_zip || "[City, State ZIP]"}

RE: Cost Breakdown & Service Justification

To Whom It May Concern,

This letter outlines the monthly care fees and services provided to ${formData.resident_name || "[Resident Name]"} at ${formData.facility_name || "[Facility Name]"}, a licensed Residential Care Facility for the Elderly (RCFE). The total monthly cost for ${formData.resident_name || "[Resident Name]"}'s care is $${totalRate.toLocaleString()}/month, broken down as follows:

══════════════════════════════════════════
Base Rate: $${parseFloat(formData.base_rate || 0).toLocaleString()}/month
══════════════════════════════════════════
This rate covers lodging and the following basic care services:
${formData.basic_services.filter(Boolean).map(s => `• ${s}`).join("\n")}

══════════════════════════════════════════
Additional Care Services: $${parseFloat(formData.additional_rate || 0).toLocaleString()}/month
══════════════════════════════════════════

Medical Complexity and Chronic Conditions
${formData.medical_complexity_items.filter(Boolean).map(s => `• ${s}`).join("\n")}

Medication and Dietary Management
${formData.medication_management_items.filter(Boolean).map(s => `• ${s}`).join("\n")}

Psychosocial and Behavioral Considerations
${formData.psychosocial_items.filter(Boolean).map(s => `• ${s}`).join("\n")}

Functional and Supervision Needs
${formData.functional_needs_items.filter(Boolean).map(s => `• ${s}`).join("\n")}

Additional Notes:
• Transportation to Appointments: $${formData.transportation_cost}/per appointment
• Incontinence Supplies: $${formData.incontinence_cost}/month

──────────────────────────────────────────
TOTAL MONTHLY RATE: $${totalRate.toLocaleString()}/month
──────────────────────────────────────────

If you have any questions or require further clarification, please do not hesitate to contact us.

${formData.facility_email}`;
  };

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `Rate Justification - ${formData.resident_name || "New"}`, "rate_justification", editingDocument, onBack, onSave);

  const EditableList = ({ field, label }) => (
    <div className="space-y-2">
      <Label className="text-xs font-semibold text-gray-600">{label}</Label>
      {formData[field].map((item, i) => (
        <div key={i} className="flex gap-2">
          <Textarea value={item} onChange={e => setArr(field, i, e.target.value)} rows={2} className="flex-1 text-sm" />
          <Button variant="ghost" size="icon" onClick={() => removeArr(field, i)} className="text-red-500 shrink-0 mt-1"><Trash2 className="w-4 h-4" /></Button>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => addArr(field)} className="w-full"><Plus className="w-4 h-4 mr-2" />Add Item</Button>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-emerald-600 to-green-700" icon={DollarSign} iconBg="bg-emerald-500"
        title="Rate Justification Letter" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(formData)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            {/* Auto-populate */}
            <div className="bg-white rounded-xl border-2 border-blue-200 p-5">
              <h3 className="font-semibold text-blue-800 mb-4">Auto-Populate from Resident</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-gray-600">Select Resident</Label>
                  <Select onValueChange={id => {
                    const r = residents.find(x => x.id === id);
                    if (r) set("resident_name", `${r.first_name} ${r.last_name}`);
                  }}>
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Choose resident..." /></SelectTrigger>
                    <SelectContent>
                      {residents.map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <SectionCard number="1" icon={DollarSign} iconColor="bg-emerald-500" title="Facility Information">
              <div className="grid grid-cols-2 gap-4">
                {[["facility_name","Facility Name"],["facility_address","Address"],["facility_city_state_zip","City, State ZIP"],["facility_email","Email"]].map(([f,l]) => (
                  <div key={f} className={f === "facility_name" ? "col-span-2" : ""}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={formData[f]} onChange={e => set(f, e.target.value)} className="mt-1" placeholder={l} />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-emerald-500" title="Resident & Rate Information">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-gray-600">Resident Name</Label>
                  <Input value={formData.resident_name} onChange={e => set("resident_name", e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Date</Label>
                  <Input value={formData.date} onChange={e => set("date", e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Base Rate ($/month)</Label>
                  <Input type="number" value={formData.base_rate} onChange={e => set("base_rate", e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Additional Care Rate ($/month)</Label>
                  <Input type="number" value={formData.additional_rate} onChange={e => set("additional_rate", e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Transportation Cost ($/appt)</Label>
                  <Input type="number" value={formData.transportation_cost} onChange={e => set("transportation_cost", e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs text-gray-600">Incontinence Supplies ($/month)</Label>
                  <Input type="number" value={formData.incontinence_cost} onChange={e => set("incontinence_cost", e.target.value)} className="mt-1" />
                </div>
              </div>
              <div className="p-4 bg-gray-50 rounded-lg mt-2">
                <p className="text-xs text-gray-500 mb-1">Total Monthly Rate</p>
                <p className="text-3xl font-bold text-emerald-600">${totalRate.toLocaleString()}</p>
              </div>
            </SectionCard>

            <SectionCard number="3" iconColor="bg-emerald-500" title="Basic Services">
              <EditableList field="basic_services" label="Included Basic Services" />
            </SectionCard>

            <SectionCard number="4" iconColor="bg-emerald-500" title="Medical Complexity & Chronic Conditions">
              <EditableList field="medical_complexity_items" label="Medical Conditions & Justifications" />
            </SectionCard>

            <SectionCard number="5" iconColor="bg-emerald-500" title="Medication & Dietary Management">
              <EditableList field="medication_management_items" label="Medication Management Items" />
            </SectionCard>

            <SectionCard number="6" iconColor="bg-emerald-500" title="Psychosocial & Behavioral Considerations">
              <EditableList field="psychosocial_items" label="Psychosocial Items" />
            </SectionCard>

            <SectionCard number="7" iconColor="bg-emerald-500" title="Functional & Supervision Needs">
              <EditableList field="functional_needs_items" label="Functional Needs" />
            </SectionCard>
          </div>

          {/* Right: Live preview */}
          <div className="space-y-6">
            <Card className="sticky top-6 border-emerald-200">
              <CardContent className="p-4">
                <h3 className="font-bold text-gray-800 mb-3">Document Preview</h3>
                <div className="text-xs font-semibold text-gray-500 mb-2">Total: <span className="text-emerald-600 text-base font-bold">${totalRate.toLocaleString()}/mo</span></div>
                <ScrollArea className="h-[600px]">
                  <pre className="whitespace-pre-wrap font-sans text-xs text-gray-600 leading-relaxed">{generateContent()}</pre>
                </ScrollArea>
                <Button variant="outline" size="sm" className="w-full mt-3 text-emerald-700 border-emerald-300" onClick={() => setIsPreviewOpen(true)}>
                  Full Preview
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Rate Justification Letter" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}