import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { FileText, Plus, Trash2 } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, useGeneratorActions } from "./GeneratorShell";

const fmt = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);

export default function CareStatementGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const stmtNum = `CS-${Date.now()}`;
  const today = new Date().toLocaleDateString("en-US");
  const dueDate = new Date(Date.now() + 30 * 86400000).toLocaleDateString("en-US");

  const [facilityInfo, setFacilityInfo] = useState(init.facilityInfo || { name: "", address: "", contactName: "", contactTitle: "", phone: "", email: "" });
  const [patientInfo, setPatientInfo] = useState(init.patientInfo || { name: "", roomNumber: "", careLevel: "", admissionDate: "", emergencyContact: "", address: "" });
  const [responsibleParty, setResponsibleParty] = useState(init.responsibleParty || { name: "", relationship: "", address: "", phone: "", email: "" });
  const [services, setServices] = useState(init.services || [{ name: "Monthly Care Services", quantity: 1, amount: 5000, description: "" }]);
  const [stmtDetails, setStmtDetails] = useState(init.stmtDetails || { statementNumber: stmtNum, billingPeriod: "", statementDate: today, dueDate, taxPercentage: 0, notes: "" });

  const subtotal = services.reduce((s, svc) => s + (svc.quantity || 0) * (svc.amount || 0), 0);
  const tax = subtotal * ((parseFloat(stmtDetails.taxPercentage) || 0) / 100);
  const total = subtotal + tax;

  const updateService = (i, f, v) => setServices(prev => prev.map((s, j) => j === i ? { ...s, [f]: v } : s));
  const addService = () => setServices(prev => [...prev, { name: "", quantity: 1, amount: 0, description: "" }]);
  const removeService = (i) => setServices(prev => prev.filter((_, j) => j !== i));

  const generateContent = () => `${facilityInfo.name || "[Facility Name]"}
${facilityInfo.address || "[Address]"}
Contact: ${facilityInfo.contactName || "[Contact]"}, ${facilityInfo.contactTitle || "[Title]"}
Phone: ${facilityInfo.phone || "[Phone]"} | Email: ${facilityInfo.email || "[Email]"}

════════════════════════════════
       CARE STATEMENT
════════════════════════════════

Statement #: ${stmtDetails.statementNumber}
Statement Date: ${stmtDetails.statementDate}
Due Date: ${stmtDetails.dueDate}${stmtDetails.billingPeriod ? `\nBilling Period: ${stmtDetails.billingPeriod}` : ""}

PATIENT/RESIDENT INFORMATION:
Name: ${patientInfo.name || "[Resident Name]"}${patientInfo.roomNumber ? `\nRoom Number: ${patientInfo.roomNumber}` : ""}${patientInfo.careLevel ? `\nCare Level: ${patientInfo.careLevel}` : ""}${patientInfo.admissionDate ? `\nAdmission Date: ${patientInfo.admissionDate}` : ""}${patientInfo.emergencyContact ? `\nEmergency Contact: ${patientInfo.emergencyContact}` : ""}${patientInfo.address ? `\nAddress: ${patientInfo.address}` : ""}

RESPONSIBLE PARTY:
Name: ${responsibleParty.name || "[Party Name]"}${responsibleParty.relationship ? `\nRelationship: ${responsibleParty.relationship}` : ""}${responsibleParty.address ? `\nAddress: ${responsibleParty.address}` : ""}${responsibleParty.phone ? `\nPhone: ${responsibleParty.phone}` : ""}${responsibleParty.email ? `\nEmail: ${responsibleParty.email}` : ""}

CARE SERVICES & CHARGES:
${services.map(s => `${s.name || "[Service]"} — Qty: ${s.quantity} @ ${fmt(s.amount)} = ${fmt((s.quantity||0)*(s.amount||0))}${s.description ? `\n  Notes: ${s.description}` : ""}`).join("\n")}

────────────────────────────────
SUMMARY:
Subtotal: ${fmt(subtotal)}
Tax (${stmtDetails.taxPercentage || 0}%): ${fmt(tax)}
TOTAL AMOUNT DUE: ${fmt(total)}
────────────────────────────────
${stmtDetails.notes ? `\nNotes: ${stmtDetails.notes}` : ""}

Thank you for choosing ${facilityInfo.name || "[Facility Name]"} for your care needs.
Payment is due by ${stmtDetails.dueDate}.

Please make checks payable to ${facilityInfo.name || "[Facility Name]"} or contact us for electronic payment options.`;

  const formData = { facilityInfo, patientInfo, responsibleParty, services, stmtDetails };
  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `Care Statement - ${patientInfo.name || "New"}`, "care_statement", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-green-600 to-blue-600" icon={FileText} iconBg="bg-green-500"
        title="Care Statement" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(formData)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <SectionCard number="1" icon={FileText} iconColor="bg-green-500" title="Facility Information">
              <div className="grid grid-cols-2 gap-4">
                {Object.entries(facilityInfo).map(([f, v]) => (
                  <div key={f} className={f === "name" || f === "address" ? "col-span-2" : ""}>
                    <Label className="text-xs text-gray-600 capitalize">{f.replace(/([A-Z])/g,' $1')}</Label>
                    <Input value={v} onChange={e => setFacilityInfo(p => ({...p,[f]:e.target.value}))} className="mt-1" />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-green-500" title="Patient / Resident Information">
              <div className="grid grid-cols-2 gap-4">
                {[["name","Resident Name"],["roomNumber","Room Number"],["careLevel","Care Level"],["admissionDate","Admission Date"],["emergencyContact","Emergency Contact"],["address","Address"]].map(([f,l]) => (
                  <div key={f} className={f==="address" ? "col-span-2" : ""}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={patientInfo[f]} onChange={e => setPatientInfo(p=>({...p,[f]:e.target.value}))} className="mt-1" type={f==="admissionDate"?"date":"text"} />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="3" iconColor="bg-green-500" title="Responsible Party">
              <div className="grid grid-cols-2 gap-4">
                {[["name","Full Name"],["relationship","Relationship"],["address","Address"],["phone","Phone"],["email","Email"]].map(([f,l]) => (
                  <div key={f} className={f==="address"?"col-span-2":""}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={responsibleParty[f]} onChange={e => setResponsibleParty(p=>({...p,[f]:e.target.value}))} className="mt-1" />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="4" iconColor="bg-green-500" title="Care Services & Charges">
              <div className="space-y-3">
                {services.map((svc, i) => (
                  <div key={i} className="p-3 bg-gray-50 rounded-lg space-y-2">
                    <div className="flex gap-2">
                      <Input placeholder="Service name" value={svc.name} onChange={e => updateService(i,"name",e.target.value)} className="flex-1 text-sm" />
                      <Input placeholder="Qty" type="number" value={svc.quantity} onChange={e => updateService(i,"quantity",parseFloat(e.target.value)||0)} className="w-20 text-sm" />
                      <Input placeholder="Amount $" type="number" value={svc.amount} onChange={e => updateService(i,"amount",parseFloat(e.target.value)||0)} className="w-32 text-sm" />
                      <span className="text-sm font-medium self-center text-green-700">{fmt((svc.quantity||0)*(svc.amount||0))}</span>
                      <Button variant="ghost" size="icon" onClick={() => removeService(i)} className="text-red-500"><Trash2 className="w-4 h-4" /></Button>
                    </div>
                    <Input placeholder="Notes / description" value={svc.description} onChange={e => updateService(i,"description",e.target.value)} className="text-sm" />
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addService} className="w-full"><Plus className="w-4 h-4 mr-2" />Add Service</Button>
              </div>
            </SectionCard>

            <SectionCard number="5" iconColor="bg-green-500" title="Statement Details">
              <div className="grid grid-cols-2 gap-4">
                {[["statementNumber","Statement #"],["billingPeriod","Billing Period"],["statementDate","Statement Date"],["dueDate","Due Date"],["taxPercentage","Tax %"]].map(([f,l]) => (
                  <div key={f}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={stmtDetails[f]} onChange={e => setStmtDetails(p=>({...p,[f]:e.target.value}))} className="mt-1" type={f==="taxPercentage"?"number":"text"} />
                  </div>
                ))}
              </div>
              <div>
                <Label className="text-xs text-gray-600">Notes</Label>
                <Textarea value={stmtDetails.notes} onChange={e => setStmtDetails(p=>({...p,notes:e.target.value}))} className="mt-1 text-sm" rows={3} />
              </div>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-green-50 to-blue-50 border-green-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Statement Summary</h3>
                <SummaryField label="Resident" value={patientInfo.name} />
                <SummaryField label="Statement #" value={stmtDetails.statementNumber} />
                <div className="space-y-2 pt-2 border-t border-green-200">
                  <div className="flex justify-between text-sm"><span>Subtotal</span><span className="font-medium">{fmt(subtotal)}</span></div>
                  <div className="flex justify-between text-sm"><span>Tax ({stmtDetails.taxPercentage || 0}%)</span><span>{fmt(tax)}</span></div>
                  <div className="p-3 bg-green-600 text-white rounded-lg">
                    <div className="text-xs opacity-80">Total Amount Due</div>
                    <div className="text-2xl font-bold">{fmt(total)}</div>
                  </div>
                </div>
                <Button variant="outline" size="sm" className="w-full mt-2 text-green-700 border-green-300" onClick={() => setIsPreviewOpen(true)}>Preview</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Care Statement Preview" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}