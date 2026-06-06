import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Stethoscope, Brain, User, Pill, Eye, Shield, Users, Car, Package, Plus, Trash2, FileText } from "lucide-react";
import { GeneratorHeader, PreviewDialog, PrintStyle, SectionCard, SummaryField, useGeneratorActions } from "./GeneratorShell";

const toUSD = v => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 }).format(v || 0);

const SERVICE_CATALOG = [
  {
    category: "Medical Complexity & Health Monitoring", icon: Stethoscope,
    services: [
      { name: "Chronic condition mgmt Low", price: 300, type: "fixed" },
      { name: "Chronic condition mgmt Moderate", price: 600, type: "fixed" },
      { name: "Chronic condition mgmt High", price: 900, type: "fixed" },
      { name: "Oxygen therapy", price: 250, type: "fixed" },
      { name: "Pain management", price: 200, type: "fixed" },
      { name: "Wound care", price: 300, type: "fixed" },
      { name: "Catheter care", price: 200, type: "fixed" },
      { name: "Insulin administration", price: 150, type: "fixed" },
      { name: "Vital signs daily", price: 150, type: "fixed" },
      { name: "Vital signs multiple", price: 300, type: "fixed" },
      { name: "Hospice coordination", price: 200, type: "fixed" },
    ],
  },
  {
    category: "Cognitive & Behavioral Support", icon: Brain,
    services: [
      { name: "MCI support", price: 200, type: "fixed" },
      { name: "Dementia supervision", price: 600, type: "fixed" },
      { name: "Wandering risk supervision", price: 400, type: "fixed" },
      { name: "Behavioral redirection", price: 250, type: "fixed" },
      { name: "Depression/anxiety support", price: 150, type: "fixed" },
      { name: "One-on-One supervision", price: 30, type: "per_unit_week", unit: "hr/wk" },
    ],
  },
  {
    category: "Mobility & ADLs", icon: User,
    services: [
      { name: "Transfer assistance", price: 300, type: "fixed" },
      { name: "Two-person transfer", price: 200, type: "fixed" },
      { name: "Bathing", price: 250, type: "fixed" },
      { name: "Dressing", price: 200, type: "fixed" },
      { name: "Feeding", price: 250, type: "fixed" },
      { name: "Continence care", price: 300, type: "fixed" },
      { name: "Exercise support", price: 150, type: "fixed" },
    ],
  },
  {
    category: "Medication Management", icon: Pill,
    services: [
      { name: "Reminders only", price: 100, type: "fixed" },
      { name: "Full administration", price: 300, type: "fixed" },
      { name: "Controlled substance", price: 150, type: "fixed" },
      { name: "Specialty injections", price: 150, type: "fixed" },
      { name: "Inhaler/nebulizer", price: 75, type: "fixed" },
    ],
  },
  {
    category: "Sensory & Communication", icon: Eye,
    services: [
      { name: "Hearing support", price: 75, type: "fixed" },
      { name: "Vision support", price: 75, type: "fixed" },
      { name: "Speech support", price: 150, type: "fixed" },
    ],
  },
  {
    category: "Lifestyle & Safety", icon: Shield,
    services: [
      { name: "High fall-risk supervision", price: 300, type: "fixed" },
      { name: "Alcohol/tobacco monitoring", price: 150, type: "fixed" },
      { name: "Special diet", price: 100, type: "fixed" },
    ],
  },
  {
    category: "Personal Care", icon: Users,
    services: [
      { name: "Laundry daily", price: 150, type: "fixed" },
      { name: "Room sanitation", price: 100, type: "fixed" },
      { name: "Hydration program", price: 100, type: "fixed" },
      { name: "Skin integrity checks", price: 150, type: "fixed" },
    ],
  },
  {
    category: "Socialization & Engagement", icon: Users,
    services: [
      { name: "Premium engagement program", price: 100, type: "fixed" },
      { name: "Companion visits", price: 25, type: "per_unit_week", unit: "hr/wk" },
    ],
  },
  {
    category: "Transportation", icon: Car,
    services: [
      { name: "Appointment coordination", price: 150, type: "fixed" },
      { name: "Escort service", price: 75, type: "per_unit_appointment", unit: "appt" },
    ],
  },
  {
    category: "Supplies & Equipment", icon: Package,
    services: [
      { name: "Incontinence supplies", price: 150, type: "fixed" },
      { name: "Medical supplies", price: 100, type: "fixed" },
      { name: "DME support", price: 100, type: "fixed" },
      { name: "Hospital bed support", price: 75, type: "fixed" },
    ],
  },
];

const defaultState = {
  facilityInfo: { name: "", address: "", contactName: "", contactTitle: "", phone: "", email: "" },
  residentInfo: { name: "", dob: "", moveInDate: "", effectiveDate: "" },
  baseRate: 5000,
  selectedServices: {},
  quantities: {},
  customAddOns: [],
  notes: { additional: "Rates subject to change with 30-day notice", transportation: "Billed separately per trip", supplies: "Incontinence supplies billed at cost" },
};

export default function CostBreakdownGenerator({ onBack, editingDocument, onSave }) {
  const init = editingDocument?.metadata || defaultState;
  const [facilityInfo, setFacilityInfo] = useState(init.facilityInfo || defaultState.facilityInfo);
  const [residentInfo, setResidentInfo] = useState(init.residentInfo || defaultState.residentInfo);
  const [baseRate, setBaseRate] = useState(init.baseRate ?? 5000);
  const [selectedServices, setSelectedServices] = useState(init.selectedServices || {});
  const [quantities, setQuantities] = useState(init.quantities || {});
  const [customAddOns, setCustomAddOns] = useState(init.customAddOns || []);
  const [notes, setNotes] = useState(init.notes || defaultState.notes);
  const [totals, setTotals] = useState({ baseRate: 0, services: 0, final: 0 });

  useEffect(() => {
    let servicesTotal = 0;
    SERVICE_CATALOG.forEach(cat => {
      cat.services.forEach(svc => {
        const key = `${cat.category}||${svc.name}`;
        if (selectedServices[key]) {
          if (svc.type === "fixed") servicesTotal += svc.price;
          else if (svc.type === "per_unit_week") servicesTotal += (quantities[key] || 0) * svc.price * 4.33;
          else if (svc.type === "per_unit_appointment") servicesTotal += (quantities[key] || 0) * svc.price;
        }
      });
    });
    customAddOns.forEach(a => { servicesTotal += parseFloat(a.price) || 0; });
    setTotals({ baseRate: parseFloat(baseRate) || 0, services: servicesTotal, final: (parseFloat(baseRate) || 0) + servicesTotal });
  }, [selectedServices, quantities, customAddOns, baseRate]);

  const generateContent = () => {
    const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
    const selectedLines = [];
    SERVICE_CATALOG.forEach(cat => {
      const catLines = [];
      cat.services.forEach(svc => {
        const key = `${cat.category}||${svc.name}`;
        if (selectedServices[key]) {
          let price = svc.price;
          if (svc.type === "per_unit_week") price = (quantities[key] || 0) * svc.price * 4.33;
          else if (svc.type === "per_unit_appointment") price = (quantities[key] || 0) * svc.price;
          catLines.push(`    • ${svc.name}: ${toUSD(price)}`);
        }
      });
      if (catLines.length) selectedLines.push(`  ${cat.category}:\n${catLines.join("\n")}`);
    });
    if (customAddOns.filter(a => a.name).length) {
      selectedLines.push(`  Custom Services:\n${customAddOns.filter(a => a.name).map(a => `    • ${a.name}: ${toUSD(a.price)}`).join("\n")}`);
    }

    return `${facilityInfo.name || "[Facility Name]"}
${facilityInfo.address || "[Address]"}
Contact: ${facilityInfo.contactName || "[Name]"}, ${facilityInfo.contactTitle || "[Title]"}
Phone: ${facilityInfo.phone || "[Phone]"} | Email: ${facilityInfo.email || "[Email]"}

Date: ${today}
Effective Date: ${residentInfo.effectiveDate || "[Effective Date]"}

RESIDENT INFORMATION:
Name: ${residentInfo.name || "[Resident Name]"}
Date of Birth: ${residentInfo.dob || "[DOB]"}${residentInfo.moveInDate ? `\nMove-in Date: ${residentInfo.moveInDate}` : ""}

Dear Responsible Party for ${residentInfo.name || "[Resident Name]"},

We are pleased to provide the following rate breakdown for the care services to be provided at ${facilityInfo.name || "[Facility Name]"}.

RATE SUMMARY:
══════════════════════════════════════════

Base Monthly Rate: ${toUSD(totals.baseRate)}
(Includes room, board, 3 meals/day, snacks, utilities, housekeeping, and standard activities)

Additional Care Services: ${toUSD(totals.services)}
${selectedLines.join("\n\n")}

──────────────────────────────────────────
TOTAL MONTHLY RATE: ${toUSD(totals.final)}
══════════════════════════════════════════

TERMS AND CONDITIONS:
• Additional Services: ${notes.additional}
• Transportation: ${notes.transportation}
• Supplies: ${notes.supplies}

This rate is guaranteed for 12 months from the effective date, subject to change with 30-day written notice for significant changes in care needs.

Sincerely,

________________________________
${facilityInfo.contactName || "[Administrator Name]"}
${facilityInfo.contactTitle || "[Title]"}
${facilityInfo.name || "[Facility Name]"}`;
  };

  const formData = { facilityInfo, residentInfo, baseRate, selectedServices, quantities, customAddOns, notes };
  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint, handleSave } =
    useGeneratorActions(generateContent, `Cost Breakdown - ${residentInfo.name || "New"}`, "cost_breakdown", editingDocument, onBack, onSave);

  const toggleService = (key) => setSelectedServices(prev => ({ ...prev, [key]: !prev[key] }));
  const setQty = (key, val) => {
    setQuantities(prev => ({ ...prev, [key]: val }));
    if (val > 0) setSelectedServices(prev => ({ ...prev, [key]: true }));
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader
        gradient="from-blue-600 to-blue-700"
        icon={FileText}
        iconBg="bg-blue-500"
        title="Cost Breakdown Letter"
        onBack={onBack}
        onCopy={handleCopy}
        onDownload={handleDownload}
        onPrint={handlePrint}
        onSave={() => handleSave(formData)}
        copyMessage={copyMessage}
      />

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            {/* Facility Info */}
            <SectionCard number="1" icon={FileText} iconColor="bg-blue-500" title="Facility Information">
              <div className="grid grid-cols-2 gap-4">
                {[["name","Facility Name"],["address","Address"],["contactName","Contact Name"],["contactTitle","Contact Title"],["phone","Phone"],["email","Email"]].map(([f,l]) => (
                  <div key={f}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={facilityInfo[f]} onChange={e => setFacilityInfo(p => ({...p,[f]:e.target.value}))} className="mt-1" placeholder={l} />
                  </div>
                ))}
              </div>
            </SectionCard>

            {/* Resident Info */}
            <SectionCard number="2" icon={User} iconColor="bg-blue-500" title="Resident Information">
              <div className="grid grid-cols-2 gap-4">
                {[["name","Resident Name"],["dob","Date of Birth"],["moveInDate","Move-in Date"],["effectiveDate","Effective Date"]].map(([f,l]) => (
                  <div key={f}>
                    <Label className="text-xs text-gray-600">{l}</Label>
                    <Input value={residentInfo[f]} onChange={e => setResidentInfo(p => ({...p,[f]:e.target.value}))} className="mt-1" placeholder={l} type={f.includes("Date") || f === "dob" ? "date" : "text"} />
                  </div>
                ))}
              </div>
            </SectionCard>

            {/* Base Rate */}
            <SectionCard number="3" icon={Package} iconColor="bg-blue-500" title="Base Monthly Rate">
              <div className="flex items-center gap-3">
                <span className="text-gray-500 font-medium">$</span>
                <Input type="number" value={baseRate} onChange={e => setBaseRate(e.target.value)} className="max-w-xs text-lg font-semibold" />
                <span className="text-sm text-gray-500">/ month</span>
              </div>
              <p className="text-xs text-gray-500">Includes room, board, 3 meals/day, snacks, utilities, housekeeping, and standard activities</p>
            </SectionCard>

            {/* Services */}
            <SectionCard number="4" icon={Stethoscope} iconColor="bg-blue-500" title="Additional Care Services">
              <Accordion type="multiple" className="space-y-2">
                {SERVICE_CATALOG.map(cat => {
                  const Icon = cat.icon;
                  return (
                    <AccordionItem key={cat.category} value={cat.category} className="border border-gray-100 rounded-lg overflow-hidden">
                      <AccordionTrigger className="px-4 py-3 hover:bg-gray-50 text-sm font-medium">
                        <div className="flex items-center gap-2">
                          <Icon className="w-4 h-4 text-gray-500" />
                          {cat.category}
                        </div>
                      </AccordionTrigger>
                      <AccordionContent className="px-4 pb-4 space-y-2">
                        {cat.services.map(svc => {
                          const key = `${cat.category}||${svc.name}`;
                          return (
                            <div key={svc.name} className="flex items-center gap-3 py-1.5">
                              <Checkbox checked={!!selectedServices[key]} onCheckedChange={() => toggleService(key)} />
                              <span className="text-sm flex-1">{svc.name}</span>
                              {svc.type !== "fixed" ? (
                                <div className="flex items-center gap-2">
                                  <Input type="number" min="0" className="w-20 h-7 text-xs" value={quantities[key] || ""} onChange={e => setQty(key, parseFloat(e.target.value) || 0)} placeholder="qty" />
                                  <span className="text-xs text-gray-500">{svc.unit}</span>
                                </div>
                              ) : null}
                              <span className="text-sm font-medium text-gray-700 w-20 text-right">
                                {svc.type === "fixed" ? toUSD(svc.price) : `${toUSD(svc.price)}/${svc.unit}`}
                              </span>
                            </div>
                          );
                        })}
                      </AccordionContent>
                    </AccordionItem>
                  );
                })}
                <AccordionItem value="custom" className="border border-gray-100 rounded-lg overflow-hidden">
                  <AccordionTrigger className="px-4 py-3 hover:bg-gray-50 text-sm font-medium">
                    <div className="flex items-center gap-2"><Plus className="w-4 h-4 text-gray-500" />Custom Add-Ons</div>
                  </AccordionTrigger>
                  <AccordionContent className="px-4 pb-4 space-y-2">
                    {customAddOns.map((addon, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input placeholder="Service name" value={addon.name} onChange={e => setCustomAddOns(prev => prev.map((a,j) => j===i ? {...a,name:e.target.value} : a))} className="flex-1 text-sm" />
                        <Input placeholder="Price" type="number" value={addon.price} onChange={e => setCustomAddOns(prev => prev.map((a,j) => j===i ? {...a,price:e.target.value} : a))} className="w-28 text-sm" />
                        <Button variant="ghost" size="icon" className="text-red-500" onClick={() => setCustomAddOns(prev => prev.filter((_,j)=>j!==i))}><Trash2 className="w-4 h-4" /></Button>
                      </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={() => setCustomAddOns(prev => [...prev, {name:"",price:""}])} className="w-full mt-1">
                      <Plus className="w-4 h-4 mr-2" />Add Custom Service
                    </Button>
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </SectionCard>

            {/* Notes */}
            <SectionCard number="5" iconColor="bg-blue-500" title="Terms & Notes">
              {[["additional","Additional Services Notes"],["transportation","Transportation Policy"],["supplies","Supplies Policy"]].map(([f,l]) => (
                <div key={f}>
                  <Label className="text-xs text-gray-600">{l}</Label>
                  <Textarea value={notes[f]} onChange={e => setNotes(p => ({...p,[f]:e.target.value}))} className="mt-1 text-sm" rows={2} />
                </div>
              ))}
            </SectionCard>
          </div>

          {/* Right Sidebar */}
          <div className="space-y-6">
            <Card className="sticky top-6 bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
              <CardContent className="p-5 space-y-3">
                <h3 className="font-bold text-gray-800">Cost Summary</h3>
                <SummaryField label="Facility" value={facilityInfo.name} />
                <SummaryField label="Resident" value={residentInfo.name} />
                <div className="space-y-2 pt-2 border-t border-blue-200">
                  <div className="flex justify-between text-sm"><span className="text-gray-600">Base Rate</span><span className="font-medium">{toUSD(totals.baseRate)}</span></div>
                  <div className="flex justify-between text-sm"><span className="text-gray-600">Additional Services</span><span className="font-medium">{toUSD(totals.services)}</span></div>
                  <div className="p-3 bg-blue-600 text-white rounded-lg mt-2">
                    <div className="text-xs opacity-80">Total Monthly Rate</div>
                    <div className="text-2xl font-bold">{toUSD(totals.final)}</div>
                  </div>
                </div>
                <Button variant="outline" size="sm" className="w-full mt-2 text-blue-700 border-blue-300" onClick={() => setIsPreviewOpen(true)}>
                  Preview Document
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} title="Cost Breakdown Letter Preview" content={generateContent()} />
      <div className="print-only"><div className="p-8 max-w-4xl mx-auto bg-white"><pre className="whitespace-pre-wrap font-sans text-sm">{generateContent()}</pre></div></div>
      <PrintStyle />
    </div>
  );
}