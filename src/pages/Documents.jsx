import React, { useState, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { format } from "date-fns";
import {
  Calculator, DollarSign, FileText, Brain, ClipboardList, Activity, Heart,
  FileCheck, Folder, Upload, Search, ChevronRight, Eye, Download, Edit,
  Share, Trash2, Loader2, Stethoscope, CreditCard, Scale, Building2, UserCog,
  HeartHandshake, Mail, Banknote, Landmark, Receipt
} from "lucide-react";

import CostBreakdownGenerator from "@/components/documents/CostBreakdownGenerator";
import RateJustificationGenerator from "@/components/documents/RateJustificationGenerator";
import CareStatementGenerator from "@/components/documents/CareStatementGenerator";
import DementiaAssessmentGenerator from "@/components/documents/DementiaAssessmentGenerator";
import RCFEPlacementEvaluationGenerator from "@/components/documents/RCFEPlacementEvaluationGenerator";
import MentalHealthAssessmentGenerator from "@/components/documents/MentalHealthAssessmentGenerator";
import HeavyCareAssessmentGenerator from "@/components/documents/HeavyCareAssessmentGenerator";
import PreplacementAppraisalGenerator from "@/components/documents/PreplacementAppraisalGenerator";
import AdmissionAgreement604Generator from "@/components/documents/AdmissionAgreement604Generator";
import MedicalAssessmentGenerator from "@/components/documents/MedicalAssessmentGenerator";
import MasterCareECMReferralGenerator from "@/components/documents/MasterCareECMReferralGenerator";
import LetterheadGenerator from "@/components/documents/LetterheadGenerator";
import CEPSDirectDepositGenerator from "@/components/documents/CEPSDirectDepositGenerator";
import AutoPayAuthorizationGenerator from "@/components/documents/AutoPayAuthorizationGenerator";
import RosterGenerator from "@/components/documents/RosterGenerator";
import CalAIMInvoiceGenerator from "@/components/documents/CalAIMInvoiceGenerator";
import Lic624Generator from "@/components/documents/Lic624Generator";
import { openStorageFile } from "@/lib/storageUrls";

const STORAGE_KEY = "saved_documents";

function loadDocuments() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch { return []; }
}

function saveToStorage(docs) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(docs));
}

const documentTypes = [
  { id: "cost_breakdown", name: "Cost Breakdown Letter", icon: Calculator, color: "bg-blue-100 text-blue-800" },
  { id: "rate_justification", name: "Rate Justification Letter", icon: DollarSign, color: "bg-emerald-100 text-emerald-800" },
  { id: "care_statement", name: "Care Statement", icon: FileText, color: "bg-green-100 text-green-800" },
  { id: "dementia_assessment", name: "Dementia Assessment", icon: Brain, color: "bg-purple-100 text-purple-800" },
  { id: "rcfe_placement", name: "RCFE Placement Evaluation", icon: ClipboardList, color: "bg-indigo-100 text-indigo-800" },
  { id: "mental_health", name: "Mental Health Assessment", icon: Activity, color: "bg-pink-100 text-pink-800" },
  { id: "heavy_care", name: "Heavy Care Assessment", icon: Heart, color: "bg-red-100 text-red-800" },
  { id: "preplacement_appraisal", name: "LIC 603 Preplacement Appraisal", icon: FileCheck, color: "bg-blue-100 text-blue-800" },
  { id: "admission_agreement", name: "LIC 604 Admission Agreement", icon: FileText, color: "bg-purple-100 text-purple-800" },
  { id: "medical_assessment", name: "LIC 602A Medical Assessment", icon: Heart, color: "bg-red-100 text-red-800" },
  { id: "mc_ecm_referral", name: "MasterCare ECM Referral", icon: HeartHandshake, color: "bg-teal-100 text-teal-800" },
  { id: "letterhead_letter", name: "Letterhead / Letter", icon: Mail, color: "bg-slate-100 text-slate-800" },
  { id: "ceps_direct_deposit", name: "CEPS Direct Deposit and Paycard Information Form", icon: Banknote, color: "bg-sky-100 text-sky-800" },
  { id: "autopay_card_authorization", name: "Auto-Pay Authorization - Credit/Debit Card", icon: CreditCard, color: "bg-emerald-100 text-emerald-800" },
  { id: "autopay_bank_authorization", name: "Auto-Pay Authorization - Bank Transfer", icon: Landmark, color: "bg-emerald-100 text-emerald-800" },
  { id: "calaim_invoice", name: "ASC CalAIM Invoice", icon: Receipt, color: "bg-teal-100 text-teal-800" },
  { id: "medical_document", name: "Medical Documents", icon: Stethoscope, color: "bg-cyan-100 text-cyan-800" },
  { id: "payer_authorization", name: "Payer Authorizations", icon: CreditCard, color: "bg-amber-100 text-amber-800" },
  { id: "legal_document", name: "Legal Documents", icon: Scale, color: "bg-slate-100 text-slate-800" },
  { id: "facility_document", name: "Facility Documents", icon: Building2, color: "bg-orange-100 text-orange-800" },
  { id: "staff_document", name: "Team Member Documents", icon: UserCog, color: "bg-teal-100 text-teal-800" },
  { id: "accounting_document", name: "Accounting Documents", icon: Calculator, color: "bg-emerald-100 text-emerald-800" },
  { id: "placement_packet", name: "Placement Packet", icon: FileText, color: "bg-purple-100 text-purple-800" },
  { id: "assessment_form", name: "Assessment Forms", icon: FileCheck, color: "bg-green-100 text-green-800" },
  { id: "insurance_doc", name: "Insurance Documents", icon: FileText, color: "bg-amber-100 text-amber-800" },
  { id: "template", name: "Templates", icon: Folder, color: "bg-gray-100 text-gray-800" },
  { id: "uploaded", name: "Uploaded Documents", icon: Upload, color: "bg-indigo-100 text-indigo-800" },
];

const documentCategories = [
  { id: "medical_document", name: "Medical Documents", icon: Stethoscope, color: "bg-cyan-100 text-cyan-800" },
  { id: "payer_authorization", name: "Payer Authorizations", icon: CreditCard, color: "bg-amber-100 text-amber-800" },
  { id: "legal_document", name: "Legal Documents", icon: Scale, color: "bg-slate-100 text-slate-800" },
  { id: "facility_document", name: "Facility Documents", icon: Building2, color: "bg-orange-100 text-orange-800" },
  { id: "staff_document", name: "Team Member Documents", icon: UserCog, color: "bg-teal-100 text-teal-800" },
  { id: "accounting_document", name: "Accounting Documents", icon: Calculator, color: "bg-emerald-100 text-emerald-800" },
];

const documentGenerators = [
  { id: "lic_624", group: "Licensing & Admission", name: "LIC 624 - Unusual Incident/Injury Report", icon: ClipboardList, color: "bg-red-100 text-red-800", description: "The state incident report form filled from a saved incident report (home, resident, dates and description). Check it, add what is missing, then download the PDF. Nothing is sent to licensing" },
  { id: "resident_roster", group: "Licensing & Admission", name: "LIC 9020A - Resident Roster", icon: ClipboardList, color: "bg-slate-100 text-slate-800", description: "Register of Facility Residents for one home, filled from the CRM's current residents. Print it again after every move-in or move-out" },
  { id: "cost_breakdown", group: "Letters & Rates", name: "Cost Breakdown Letter", icon: Calculator, color: "bg-blue-100 text-blue-800", description: "Generate detailed cost breakdown letters for facilities" },
  { id: "rate_justification", group: "Letters & Rates", name: "Rate Justification Letter", icon: DollarSign, color: "bg-emerald-100 text-emerald-800", description: "Generate rate justification letters with auto-populated resident and facility data" },
  { id: "care_statement", group: "Assessments & Placement", name: "Care Statement", icon: FileText, color: "bg-green-100 text-green-800", description: "Create comprehensive care statements for residents" },
  { id: "dementia_assessment", group: "Assessments & Placement", name: "Dementia Health Assessment", icon: Brain, color: "bg-purple-100 text-purple-800", description: "Complete dementia health assessment forms" },
  { id: "rcfe_placement", group: "Assessments & Placement", name: "RCFE Placement Evaluation", icon: ClipboardList, color: "bg-indigo-100 text-indigo-800", description: "Evaluate RCFE location suitability for placement" },
  { id: "mental_health", group: "Assessments & Placement", name: "Mental Health Assessment", icon: Activity, color: "bg-pink-100 text-pink-800", description: "Comprehensive mental health assessment form" },
  { id: "heavy_care", group: "Assessments & Placement", name: "Heavy Care Assessment", icon: Heart, color: "bg-red-100 text-red-800", description: "Assessment for heavy care and ADL requirements" },
  { id: "preplacement_appraisal", group: "Licensing & Admission", name: "LIC 603 - Preplacement Appraisal", icon: FileCheck, color: "bg-blue-100 text-blue-800", description: "California state form for RCFE admission" },
  { id: "admission_agreement", group: "Licensing & Admission", name: "LIC 604 - Admission Agreement", icon: FileText, color: "bg-purple-100 text-purple-800", description: "Generate a filled LIC 604 from the current template and save it to the resident's documents" },
  { id: "medical_assessment", group: "Licensing & Admission", name: "LIC 602A - Medical Assessment", icon: Heart, color: "bg-red-100 text-red-800", description: "Medical assessment for residential care facilities for the elderly" },
  { id: "mc_ecm_referral", group: "Assessments & Placement", name: "MasterCare ECM Referral", icon: HeartHandshake, color: "bg-teal-100 text-teal-800", description: "Auto-fill the MasterCare ECM referral from assessment data and save the filled PDF to the resident's documents" },
  { id: "letterhead_letter", group: "Letters & Rates", name: "Letterhead / Letter", icon: Mail, color: "bg-slate-100 text-slate-800", description: "Write a letter on a home's letterhead, optionally addressed RE: a resident" },
  { id: "ceps_direct_deposit", group: "Accounting", name: "CEPS Direct Deposit and Paycard Information Form", icon: Banknote, color: "bg-sky-100 text-sky-800", description: "Print the 2-page CEPS direct deposit / Rapid! paycard form with the client's name filled in. Bank numbers and SSN stay blank for the client to write in" },
  { id: "autopay_card_authorization", group: "Accounting", name: "Auto-Pay Authorization - Credit/Debit Card", icon: CreditCard, color: "bg-emerald-100 text-emerald-800", description: "Letter a resident signs to let the home charge a credit/debit card for rent (up to 3% on credit cards, no fee on debit). Pick the resident and the name fills in" },
  { id: "autopay_bank_authorization", group: "Accounting", name: "Auto-Pay Authorization - Bank Transfer", icon: Landmark, color: "bg-emerald-100 text-emerald-800", description: "Letter a resident signs to let the home charge a bank account for rent (up to 1% fee). Bank numbers stay blank to write by hand" },
  { id: "calaim_invoice", group: "Accounting", name: "ASC CalAIM Invoice", icon: Receipt, color: "bg-teal-100 text-teal-800", description: "ECM and Community Supports invoice claim form for A Senior Connection. Pick the resident, enter the billing period, then print or save as PDF to email to ASC. Steps are in Team Hub under Accountant" },
];

// admission_agreement is intentionally NOT editable: the LIC 604 flow generates a
// server-side DOCX + resident_document row (not a localStorage draft), so there is
// no local document to re-open for editing.
const GENERATOR_GROUPS = ["Licensing & Admission", "Assessments & Placement", "Letters & Rates", "Accounting"];

const EDITABLE_TYPES = ["calaim_invoice", "cost_breakdown", "rate_justification", "care_statement", "dementia_assessment", "rcfe_placement", "mental_health", "heavy_care", "preplacement_appraisal", "medical_assessment", "letterhead_letter", "ceps_direct_deposit", "autopay_card_authorization", "autopay_bank_authorization"];

const typeToView = {
  cost_breakdown: "cost_breakdown_generator",
  rate_justification: "rate_justification_generator",
  care_statement: "care_statement_generator",
  dementia_assessment: "dementia_assessment_generator",
  rcfe_placement: "rcfe_placement_generator",
  mental_health: "mental_health_generator",
  heavy_care: "heavy_care_generator",
  preplacement_appraisal: "preplacement_appraisal_generator",
  admission_agreement: "admission_agreement_generator",
  medical_assessment: "medical_assessment_generator",
  mc_ecm_referral: "mc_ecm_referral_generator",
  letterhead_letter: "letterhead_letter_generator",
  ceps_direct_deposit: "ceps_direct_deposit_generator",
  autopay_card_authorization: "autopay_card_authorization_generator",
  autopay_bank_authorization: "autopay_bank_authorization_generator",
  resident_roster: "resident_roster_generator",
  lic_624: "lic_624_generator",
  calaim_invoice: "calaim_invoice_generator",
};

export default function Documents() {
   const location = useLocation();
   const navigate = useNavigate();
   const [view, setView] = useState("list");
   const [editingDocument, setEditingDocument] = useState(null);
   const [viewingDocument, setViewingDocument] = useState(null);
   const [searchQuery, setSearchQuery] = useState("");
   const [selectedType, setSelectedType] = useState("all");
   const [isUploading, setIsUploading] = useState(false);
   const [documents, setDocuments] = useState(loadDocuments);

   // Handle category from URL query params
   useEffect(() => {
     const params = new URLSearchParams(location.search);
     const category = params.get("category");
     if (category) {
       setSelectedType(category);
     }
     // Lead card button: /documents?generator=mc_ecm_referral&lead=<lead id> opens the referral form already filled for that lead.
     if (params.get("generator") === "mc_ecm_referral" && params.get("lead")) {
       setView("mc_ecm_referral_generator");
     }
   }, [location.search]);

  const saveDocument = (data) => {
    const now = new Date().toISOString();
    let updated;
    if (editingDocument) {
      updated = documents.map(d => d.id === editingDocument.id
        ? { ...d, ...data, updatedAt: now }
        : d
      );
    } else {
      const newDoc = {
        id: Date.now().toString(),
        createdAt: now,
        updatedAt: now,
        createdBy: "user@carehome.com",
        tags: [],
        ...data,
      };
      updated = [newDoc, ...documents];
    }
    setDocuments(updated);
    saveToStorage(updated);
    setEditingDocument(null);
    // The referral form opened from a lead card goes back to that lead once it is saved.
    const fromLead = new URLSearchParams(location.search).get("lead");
    if (data?.type === "mc_ecm_referral" && fromLead) {
      navigate(`/leads/${fromLead}`);
      return;
    }
    setView("list");
  };

  const handleDocumentDelete = (id) => {
    const updated = documents.filter(d => d.id !== id);
    setDocuments(updated);
    saveToStorage(updated);
  };

  const handleDocumentView = (doc) => setViewingDocument(doc);

  // A stored file (an upload, or a generated PDF such as the MasterCare ECM Referral, whose record keeps the
  // file's link as its content) opens the real file. Only plain-text documents show their text.
  const isStoredFile = (doc) =>
    typeof doc?.content === "string" &&
    /^https?:\/\//.test(doc.content.trim()) &&
    (doc.type === "uploaded" || !!doc.metadata?.file_url || !/\s/.test(doc.content.trim()));

  const handleDocumentDownload = (doc) => {
    if (isStoredFile(doc)) {
      openStorageFile(doc.content.trim());
    } else {
      const blob = new Blob([doc.content || ""], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${(doc.name || "document").replace(/[^a-zA-Z0-9]/g, "_")}.txt`;
      link.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleDocumentEdit = (doc) => {
    setEditingDocument(doc);
    setView(typeToView[doc.type]);
  };

  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    setIsUploading(true);
    // Use active category filter as the type if it's a category type, otherwise "uploaded"
    const categoryTypes = ["medical_document","payer_authorization","legal_document","facility_document","staff_document","accounting_document"];
    const uploadType = categoryTypes.includes(selectedType) ? selectedType : "uploaded";
    for (const file of files) {
      try {
        const up = await uploadFileToSupabase(file, 'uploadResidentDocument', { resident_id: 'general' });
        const file_url = up.success ? up.file_url : "";
        saveDocument({
          name: file.name,
          type: uploadType,
          size: `${Math.round(file.size / 1024)} KB`,
          content: file_url,
          tags: ["uploaded", uploadType.replace("_", " ")],
          metadata: { originalName: file.name, fileSize: file.size, fileType: file.type },
        });
      } catch (err) {
        console.error("Upload failed:", err);
      }
    }
    setIsUploading(false);
  };

  const filteredDocuments = documents.filter(doc => {
    const matchesType = selectedType === "all" || doc.type === selectedType;
    const matchesSearch = !searchQuery ||
      (doc.name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
      (doc.tags || []).some(tag => tag.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesType && matchesSearch;
  });

  // Owner 2026-12-17: an Administrator Overseer now gets this whole page (the other Document Generators have no
  // data behind her home locks anyway), so there is no separate overseer view.

  // Generator routing
  if (view !== "list") {
    // Opened from a lead card: Back goes to that lead, not the generator list.
    const refLead = new URLSearchParams(location.search).get("lead");
    const genProps = {
      onBack: () => { setView("list"); setEditingDocument(null); },
      editingDocument,
      onSave: saveDocument,
    };
    const generators = {
      cost_breakdown_generator: <CostBreakdownGenerator {...genProps} />,
      rate_justification_generator: <RateJustificationGenerator {...genProps} />,
      care_statement_generator: <CareStatementGenerator {...genProps} />,
      dementia_assessment_generator: <DementiaAssessmentGenerator {...genProps} />,
      rcfe_placement_generator: <RCFEPlacementEvaluationGenerator {...genProps} />,
      mental_health_generator: <MentalHealthAssessmentGenerator {...genProps} />,
      heavy_care_generator: <HeavyCareAssessmentGenerator {...genProps} />,
      preplacement_appraisal_generator: <PreplacementAppraisalGenerator {...genProps} />,
      admission_agreement_generator: <AdmissionAgreement604Generator {...genProps} />,
      medical_assessment_generator: <MedicalAssessmentGenerator {...genProps} />,
      mc_ecm_referral_generator: <MasterCareECMReferralGenerator {...genProps} {...(refLead ? { onBack: () => navigate(`/leads/${refLead}`) } : {})} initialLeadId={refLead} />,
      letterhead_letter_generator: <LetterheadGenerator {...genProps} />,
      ceps_direct_deposit_generator: <CEPSDirectDepositGenerator {...genProps} />,
      autopay_card_authorization_generator: <AutoPayAuthorizationGenerator key="card" variant="card" {...genProps} />,
      autopay_bank_authorization_generator: <AutoPayAuthorizationGenerator key="bank" variant="bank" {...genProps} />,
      resident_roster_generator: <RosterGenerator {...genProps} />,
      lic_624_generator: <Lic624Generator {...genProps} />,
      calaim_invoice_generator: <CalAIMInvoiceGenerator {...genProps} />,
    };
    return generators[view] || null;
  }

  return (
    <div className="flex h-[calc(100vh-56px)] overflow-hidden bg-gray-50 max-md:-m-4 max-md:h-auto max-md:flex-col max-md:overflow-visible">
      {/* Left Sidebar */}
      <div className="w-80 bg-white border-r border-gray-200 flex flex-col shrink-0 max-md:w-full max-md:border-r-0 max-md:border-b">
        <div className="p-6 border-b border-gray-200 max-md:p-4">
           <h2 className="text-2xl font-bold text-gray-900">Documents</h2>
           <p className="text-sm text-gray-600 mt-1">Generators, storage, and organization</p>
         </div>

        <ScrollArea className="flex-1 p-4 max-md:p-2">
          <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3 px-3">Document Generators</h3>
          <div className="space-y-4">
            {GENERATOR_GROUPS.map(groupName => (
              <div key={groupName}>
                <div className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider mb-1 px-3">{groupName}</div>
                <div className="space-y-1">
                  {documentGenerators.filter(g => g.group === groupName).map(generator => {
                    const Icon = generator.icon;
                    return (
                      <button
                        key={generator.id}
                        onClick={() => setView(`${generator.id}_generator`)}
                        className="w-full flex items-center gap-3 px-4 py-3 rounded-lg hover:bg-gray-50 transition-colors text-left group"
                      >
                        <div className={`p-2 rounded-lg ${generator.color} shrink-0`}>
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-gray-900 text-sm">{generator.name}</div>
                          <div className="text-xs text-gray-500 truncate max-md:whitespace-normal max-md:line-clamp-2">{generator.description}</div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-gray-400 group-hover:text-gray-600 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 pt-4 border-t border-gray-200">
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3 px-3">Actions</h3>
          </div>

          <label className="cursor-pointer">
            <div className="w-full flex items-center gap-3 px-4 py-3 rounded-lg hover:bg-gray-50 transition-colors">
              <div className="p-2 rounded-lg bg-indigo-100 text-indigo-800">
                {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              </div>
              <div className="flex-1">
                <div className="font-medium text-gray-900 text-sm">Upload Document</div>
                <div className="text-xs text-gray-500">
                  {["medical_document","payer_authorization","legal_document","facility_document","staff_document","accounting_document"].includes(selectedType)
                    ? `Uploading to: ${documentCategories.find(c => c.id === selectedType)?.name}`
                    : "PDF, DOC, PNG, JPG"}
                </div>
              </div>
            </div>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={handleFileUpload}
              accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.txt"
              disabled={isUploading}
            />
          </label>

          <button className="w-full flex items-center gap-3 px-4 py-3 rounded-lg hover:bg-gray-50 transition-colors text-left">
            <div className="p-2 rounded-lg bg-gray-100 text-gray-800">
              <Folder className="w-4 h-4" />
            </div>
            <div className="flex-1">
              <div className="font-medium text-gray-900 text-sm">New Template</div>
              <div className="text-xs text-gray-500">Create custom template</div>
            </div>
          </button>
        </ScrollArea>
      </div>

      {/* Main Content. Phones: one page that scrolls; with a category picked (Medical Documents) the list comes first. */}
      <div className={`flex-1 flex flex-col overflow-hidden max-md:overflow-visible ${selectedType !== "all" ? "max-md:order-first" : ""}`}>
        {/* Search + Filter Bar */}
        <div className="bg-white border-b border-gray-200 p-6 shrink-0 max-md:p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" />
              <Input
                placeholder="Search documents by name or tags..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="pl-10 bg-gray-50 border-gray-200"
              />
            </div>
            <select
              value={selectedType}
              onChange={e => setSelectedType(e.target.value)}
              className="px-4 py-2 border border-gray-200 rounded-md bg-white text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">All Types</option>
              {documentTypes.map(type => (
                <option key={type.id} value={type.id}>{type.name}</option>
              ))}
            </select>
          </div>
          <div className="mt-3 text-sm text-gray-600">
            Showing <span className="font-medium">{filteredDocuments.length}</span> of <span className="font-medium">{documents.length}</span> documents
          </div>
        </div>

        {/* Document Grid */}
        <ScrollArea className="flex-1 p-6 max-md:p-4">
          {filteredDocuments.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 max-md:py-10 text-center">
              <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                <FileText className="w-8 h-8 text-gray-400" />
              </div>
              <h3 className="text-lg font-semibold text-gray-700 mb-1">No documents yet</h3>
              <p className="text-sm text-gray-500 max-w-sm">Use a document generator from the sidebar or upload a file to get started.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {filteredDocuments.map(doc => {
                const typeInfo = documentTypes.find(t => t.id === doc.type) || documentTypes[documentTypes.length - 1];
                const Icon = typeInfo.icon;
                return (
                  <Card key={doc.id} className="border-0 shadow-sm hover:shadow-md transition-shadow">
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3 mb-3">
                        <div className="p-2 rounded-lg bg-gray-50 shrink-0">
                          <Icon className="w-5 h-5 text-gray-600" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-medium text-gray-900 truncate mb-1 text-sm">{doc.name}</h3>
                          <Badge className={`text-xs ${typeInfo.color} border-0`}>
                            {typeInfo.name}
                          </Badge>
                        </div>
                      </div>

                      <div className="text-xs text-gray-500 space-y-1 mb-3">
                        <div className="flex items-center justify-between">
                          <span>{doc.size || "—"}</span>
                          <span>{doc.createdAt ? format(new Date(doc.createdAt), "MMM d") : ""}</span>
                        </div>
                        <div className="truncate">By: {doc.createdBy?.split("@")[0] || "—"}</div>
                      </div>

                      {doc.tags?.length > 0 && (
                        <div className="flex flex-wrap gap-1 mb-3">
                          {doc.tags.slice(0, 3).map(tag => (
                            <Badge key={tag} variant="outline" className="text-xs">{tag}</Badge>
                          ))}
                          {doc.tags.length > 3 && <Badge variant="outline" className="text-xs">+{doc.tags.length - 3}</Badge>}
                        </div>
                      )}

                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-0.5">
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleDocumentView(doc)} title="View">
                            <Eye className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleDocumentDownload(doc)} title="Download">
                            <Download className="w-4 h-4" />
                          </Button>
                          {EDITABLE_TYPES.includes(doc.type) && (
                            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleDocumentEdit(doc)} title="Edit">
                              <Edit className="w-4 h-4" />
                            </Button>
                          )}
                          <Button variant="ghost" size="icon" className="h-8 w-8" title="Share">
                            <Share className="w-4 h-4" />
                          </Button>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-red-500 hover:text-red-600 hover:bg-red-50"
                          onClick={() => handleDocumentDelete(doc.id)}
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </div>

      {/* Document Viewer Dialog */}
      <Dialog open={!!viewingDocument} onOpenChange={() => setViewingDocument(null)}>
        <DialogContent className="max-w-4xl h-[90vh] flex flex-col p-0 max-md:h-[92dvh] max-md:overflow-hidden">
          <DialogHeader className="p-6 border-b shrink-0 max-md:p-4 max-md:pr-12">
            <DialogTitle>{viewingDocument?.name}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-y-auto overscroll-contain bg-gray-100 p-8 max-md:p-3">
            <div className="max-w-3xl mx-auto bg-white shadow-lg p-12 max-md:p-5">
              {isStoredFile(viewingDocument) ? (
                <div className="text-center space-y-4">
                  <p className="text-gray-500">This document is stored as an uploaded file.</p>
                  <Button onClick={() => openStorageFile(viewingDocument.content.trim())}>Open File</Button>
                </div>
              ) : (
                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed">
                  {viewingDocument?.content}
                </pre>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}