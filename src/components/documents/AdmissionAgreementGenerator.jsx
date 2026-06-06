import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { FileText } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, ImportantNotice, useGeneratorActions } from "./GeneratorShell";

const fmt = (n) => n ? `$${parseFloat(n).toLocaleString()}` : "$0";

export default function AdmissionAgreementGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || {};
  const [f, setF] = useState({
    facility_name:"", facility_type:"Residential Care Facility for the Elderly (RCFE)",
    facility_address:"", facility_city:"", facility_state:"CA", facility_zip:"", facility_telephone:"",
    client_name:"", client_ssn:"", client_birthdate:"",
    room_type_single:false, room_type_double:false,
    basic_rate_amount:"", basic_rate_ssi:false, basic_rate_government:false, basic_rate_government_amount:"",
    basic_rate_payment:"advance",
    optional_services:[{service:"",time:"",rate:"",schedule:""}],
    optional_services_total:"", optional_services_payment:"advance",
    total_monthly_rate:"",
    eviction_policy_line1:"", eviction_policy_line2:"", eviction_policy_line3:"",
    visiting_policy:"Visitors are welcome at reasonable hours with advance notice.",
    refund_policy:"",
    holding_rate_same:true, holding_rate_amount:"",
    client_pay_advance:false, client_pay_arrears:false,
    client_purchase_optional_yes:false, client_purchase_optional_no:false,
    funding_source_private:false, funding_source_ssi:false, funding_source_government:false,
    client_signature:"", client_signature_date:"",
    licensee_signature:"", licensee_signature_date:"",
    authorized_rep_signature:"", authorized_rep_signature_date:"",
    discharge_date:"",
    ...init,
  });
  const set = (field, val) => setF(p => ({ ...p, [field]: val }));

  const generateContent = () => `LIC 604 — ADMISSION AGREEMENT GUIDE
(California Department of Social Services — FOR REFERENCE ONLY)
════════════════════════════════════════════

1. FACILITY INFORMATION
Name: ${f.facility_name || "[Not Provided]"}
Type: ${f.facility_type || "[Not Provided]"}
Address: ${f.facility_address || "[Not Provided]"}, ${f.facility_city || "[City]"}, ${f.facility_state || "CA"} ${f.facility_zip || "[ZIP]"}
Telephone: ${f.facility_telephone || "[Not Provided]"}

2. BASIC SERVICES
Client: ${f.client_name || "[Not Provided]"}
SSN: ${f.client_ssn ? "***-**-" + f.client_ssn.slice(-4) : "[Not Provided]"}
Birthdate: ${f.client_birthdate || "[Not Provided]"}
Room Type: ${[f.room_type_single?"Single":null, f.room_type_double?"Double":null].filter(Boolean).join(", ") || "[Not Selected]"}

Basic Rate: ${f.basic_rate_amount ? fmt(f.basic_rate_amount) : "[Not Provided]"}/month
Payment: In ${f.basic_rate_payment || "advance"}

3. OPTIONAL SERVICES
${f.optional_services.filter(s => s.service).map((s,i) => `  ${i+1}. ${s.service} — Rate: ${s.rate ? fmt(s.rate) : "N/A"} (${s.schedule || "N/A"})`).join("\n") || "  None specified"}
Optional Services Total: ${fmt(f.optional_services_total)}/month

4. TOTAL MONTHLY RATE
${fmt(f.total_monthly_rate)}/month

5. EVICTION PROCEDURES (Reason 3 — Licensee's custom policy):
${f.eviction_policy_line1 || "[Not Provided]"}
${f.eviction_policy_line2 || ""}
${f.eviction_policy_line3 || ""}

6. VISITING POLICY
${f.visiting_policy || "[Not Provided]"}

10. REFUND POLICY
${f.refund_policy || "[Not Provided]"}

11. HOLDING RATE FOR TEMPORARY LEAVE
${f.holding_rate_same ? "Same as Item 2 — " + fmt(f.basic_rate_amount) : fmt(f.holding_rate_amount)} per month

13. CLIENT OBLIGATIONS
Payment: ${f.client_pay_advance ? "In advance" : f.client_pay_arrears ? "In arrears" : "[Not Selected]"}
Optional Services: ${f.client_purchase_optional_yes ? "Client elects to purchase optional services" : f.client_purchase_optional_no ? "Client does not elect optional services" : "[Not Selected]"}

14-15. FUNDING SOURCE
${[f.funding_source_private?"Private Pay":null, f.funding_source_ssi?"SSI/SSP":null, f.funding_source_government?"Government":null].filter(Boolean).join(", ") || "[Not Selected]"}

17. SIGNATURES
CLIENT: ${f.client_signature || "[Not Signed]"} | Date: ${f.client_signature_date || "[Not Provided]"}
LICENSEE: ${f.licensee_signature || "[Not Signed]"} | Date: ${f.licensee_signature_date || "[Not Provided]"}
AUTHORIZED REP: ${f.authorized_rep_signature || "[Not Signed]"} | Date: ${f.authorized_rep_signature_date || "[Not Provided]"}
${f.discharge_date ? `Discharge Date: ${f.discharge_date}` : ""}

────────────────────────────────────────────────
NOTE: Admission agreements shall be completed and signed in duplicate — one copy to the client/authorized representative, one retained by the facility.`;

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `LIC 604 - ${f.client_name || "New"}`, "admission_agreement", editingDocument, onBack, onSave);

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-indigo-600 to-purple-700" icon={FileText} iconBg="bg-indigo-500"
        title="LIC 604 — Admission Agreement" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} onSave={() => handleSave(f)} copyMessage={copyMessage} />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <ImportantNotice color="amber">NOTE: THIS IS A GUIDE ONLY AND IS NOT TO BE USED AS AN ADMISSION AGREEMENT.</ImportantNotice>

            <SectionCard number="1" icon={FileText} iconColor="bg-indigo-500" title="Facility Information">
              <div className="grid grid-cols-2 gap-4">
                {[["facility_name","Facility Name"],["facility_type","Facility Type"],["facility_address","Address"],["facility_city","City"],["facility_state","State"],["facility_zip","ZIP"],["facility_telephone","Telephone"]].map(([field,label]) => (
                  <div key={field} className={field==="facility_name"||field==="facility_type"||field==="facility_address"?"col-span-2":""}>
                    <Label className="text-xs text-gray-600">{label}</Label>
                    <Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" />
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="2" iconColor="bg-indigo-500" title="Basic Services">
              <div className="grid grid-cols-2 gap-4">
                <div><Label className="text-xs text-gray-600">Client Name</Label><Input value={f.client_name} onChange={e => set("client_name",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">Date of Birth</Label><Input type="date" value={f.client_birthdate} onChange={e => set("client_birthdate",e.target.value)} className="mt-1 text-sm" /></div>
                <div><Label className="text-xs text-gray-600">SSN (optional)</Label><Input value={f.client_ssn} onChange={e => set("client_ssn",e.target.value)} className="mt-1 text-sm" /></div>
              </div>
              <div>
                <Label className="text-xs text-gray-600">Room Type</Label>
                <div className="flex gap-6 mt-2">
                  <label className="flex items-center gap-2"><Checkbox checked={f.room_type_single} onCheckedChange={v => set("room_type_single",v)} /><span className="text-sm">Single</span></label>
                  <label className="flex items-center gap-2"><Checkbox checked={f.room_type_double} onCheckedChange={v => set("room_type_double",v)} /><span className="text-sm">Double</span></label>
                </div>
              </div>
              <div><Label className="text-xs text-gray-600">Basic Monthly Rate ($)</Label><Input type="number" value={f.basic_rate_amount} onChange={e => set("basic_rate_amount",e.target.value)} className="mt-1 text-sm" /></div>
              <div>
                <Label className="text-xs text-gray-600">Payment Timing</Label>
                <div className="flex gap-6 mt-2">
                  {["advance","arrears"].map(o => <label key={o} className="flex items-center gap-2 cursor-pointer"><input type="radio" checked={f.basic_rate_payment===o} onChange={() => set("basic_rate_payment",o)} /><span className="text-sm capitalize">In {o}</span></label>)}
                </div>
              </div>
            </SectionCard>

            <SectionCard number="3" iconColor="bg-indigo-500" title="Optional Services">
              <div className="space-y-3">
                {f.optional_services.map((svc, i) => (
                  <div key={i} className="grid grid-cols-4 gap-2">
                    <Input placeholder="Service" value={svc.service} onChange={e => setF(p => ({...p, optional_services: p.optional_services.map((s,j) => j===i ? {...s,service:e.target.value} : s)}))} className="col-span-2 text-sm" />
                    <Input placeholder="Rate $" value={svc.rate} onChange={e => setF(p => ({...p, optional_services: p.optional_services.map((s,j) => j===i ? {...s,rate:e.target.value} : s)}))} className="text-sm" />
                    <Input placeholder="Schedule" value={svc.schedule} onChange={e => setF(p => ({...p, optional_services: p.optional_services.map((s,j) => j===i ? {...s,schedule:e.target.value} : s)}))} className="text-sm" />
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => setF(p => ({...p, optional_services: [...p.optional_services, {service:"",time:"",rate:"",schedule:""}]}))}>+ Add Service</Button>
              </div>
              <div><Label className="text-xs text-gray-600">Total Optional Services ($/month)</Label><Input type="number" value={f.optional_services_total} onChange={e => set("optional_services_total",e.target.value)} className="mt-1 text-sm" /></div>
            </SectionCard>

            <SectionCard number="4" iconColor="bg-indigo-500" title="Total Monthly Rate">
              <div className="p-4 bg-gradient-to-r from-green-50 to-emerald-50 rounded-lg border border-green-200">
                <Label className="text-xs text-gray-600">Total Monthly Rate ($)</Label>
                <Input type="number" value={f.total_monthly_rate} onChange={e => set("total_monthly_rate",e.target.value)} className="mt-1 text-xl font-bold" />
                {f.total_monthly_rate && <p className="text-2xl font-bold text-green-700 mt-2">{fmt(f.total_monthly_rate)}/month</p>}
              </div>
            </SectionCard>

            <SectionCard number="5" iconColor="bg-indigo-500" title="Eviction Procedures (Reason 3)">
              {[["eviction_policy_line1","Line 1"],["eviction_policy_line2","Line 2"],["eviction_policy_line3","Line 3"]].map(([field,label]) => (
                <div key={field}><Label className="text-xs text-gray-600">{label}</Label><Input value={f[field]} onChange={e => set(field,e.target.value)} className="mt-1 text-sm" /></div>
              ))}
            </SectionCard>

            <SectionCard number="6" iconColor="bg-indigo-500" title="Visiting Policy">
              <Textarea value={f.visiting_policy} onChange={e => set("visiting_policy",e.target.value)} className="text-sm" rows={4} />
            </SectionCard>

            <SectionCard number="10" iconColor="bg-indigo-500" title="Refund Policy">
              <Textarea value={f.refund_policy} onChange={e => set("refund_policy",e.target.value)} className="text-sm" rows={3} placeholder="Describe refund policy..." />
            </SectionCard>

            <SectionCard number="11" iconColor="bg-indigo-500" title="Holding Rate for Temporary Leave">
              <label className="flex items-center gap-3 cursor-pointer">
                <Checkbox checked={f.holding_rate_same} onCheckedChange={v => set("holding_rate_same",v)} />
                <span className="text-sm">Same as Item 2 ({fmt(f.basic_rate_amount)}/month)</span>
              </label>
              {!f.holding_rate_same && (
                <div><Label className="text-xs text-gray-600">Different Rate ($)</Label><Input type="number" value={f.holding_rate_amount} onChange={e => set("holding_rate_amount",e.target.value)} className="mt-1 text-sm" /></div>
              )}
            </SectionCard>

            <SectionCard number="13" iconColor="bg-indigo-500" title="Client Obligations">
              <div className="space-y-2">
                <Label className="text-xs text-gray-600">Payment Method</Label>
                <div className="flex gap-6">
                  <label className="flex items-center gap-2"><Checkbox checked={f.client_pay_advance} onCheckedChange={v => set("client_pay_advance",v)} /><span className="text-sm">In Advance</span></label>
                  <label className="flex items-center gap-2"><Checkbox checked={f.client_pay_arrears} onCheckedChange={v => set("client_pay_arrears",v)} /><span className="text-sm">In Arrears</span></label>
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs text-gray-600">Optional Services Election</Label>
                <div className="flex gap-6">
                  <label className="flex items-center gap-2"><Checkbox checked={f.client_purchase_optional_yes} onCheckedChange={v => set("client_purchase_optional_yes",v)} /><span className="text-sm">Elects optional services</span></label>
                  <label className="flex items-center gap-2"><Checkbox checked={f.client_purchase_optional_no} onCheckedChange={v => set("client_purchase_optional_no",v)} /><span className="text-sm">Does not elect optional services</span></label>
                </div>
              </div>
            </SectionCard>

            <SectionCard number="14" iconColor="bg-indigo-500" title="Funding Source">
              <div className="flex gap-6">
                {[["funding_source_private","Private Pay"],["funding_source_ssi","SSI/SSP"],["funding_source_government","Government"]].map(([field,label]) => (
                  <label key={field} className="flex items-center gap-2"><Checkbox checked={f[field]} onCheckedChange={v => set(field,v)} /><span className="text-sm">{label}</span></label>
                ))}
              </div>
            </SectionCard>

            <SectionCard number="17" iconColor="bg-indigo-500" title="Signatures">
              <div className="grid grid-cols-2 gap-6">
                {[["client","CLIENT","client_signature","client_signature_date"],["licensee","LICENSEE","licensee_signature","licensee_signature_date"],["authorized_rep","AUTHORIZED REP","authorized_rep_signature","authorized_rep_signature_date"]].map(([,label,sigField,dateField]) => (
                  <div key={sigField} className="space-y-2">
                    <Label className="text-xs font-semibold text-gray-600">{label}</Label>
                    <div><Label className="text-xs">Signature</Label><Input value={f[sigField]} onChange={e => set(sigField,e.target.value)} className="mt-1 text-sm" placeholder="Type name to sign" /></div>
                    <div><Label className="text-xs">Date</Label><Input type="date" value={f[dateField]} onChange={e => set(dateField,e.target.value)} className="mt-1 text-sm" /></div>
                  </div>
                ))}
              </div>
              <div><Label className="text-xs text-gray-600">Discharge Date</Label><Input type="date" value={f.discharge_date} onChange={e => set("discharge_date",e.target.value)} className="mt-1 text-sm" /></div>
              <p className="text-xs text-gray-400 mt-2">Admission agreements shall be completed and signed in duplicate...</p>
            </SectionCard>
          </div>

          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-indigo-50 to-purple-50 border-indigo-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">LIC 604 Summary</h3>
                <SummaryField label="Facility" value={f.facility_name} />
                <SummaryField label="Client" value={f.client_name} />
                <div className="space-y-1 pt-2 border-t">
                  <div className="flex justify-between text-sm"><span>Basic Rate</span><span>{fmt(f.basic_rate_amount)}</span></div>
                  <div className="flex justify-between text-sm"><span>Optional</span><span>{fmt(f.optional_services_total)}</span></div>
                  <div className="flex justify-between font-bold"><span>Total</span><span className="text-indigo-600">{fmt(f.total_monthly_rate)}</span></div>
                </div>
                <Button variant="outline" size="sm" className="w-full text-indigo-700 border-indigo-300" onClick={() => setIsPreviewOpen(true)}>Preview Document</Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="LIC 604 Admission Agreement" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}