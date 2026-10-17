import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Upload, FileText, Trash2, ExternalLink, Lock } from "lucide-react";
import { isSensitiveDocType } from "@/lib/sensitiveDocTypes";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { isPinLockedDocType } from "@/lib/pinLockedDocTypes";
import { PIN_LENGTH } from "@/lib/pinPolicy";
import { uploadPinLockedDoc, describePinError } from "@/lib/pinLockedDocsApi";
import PinLockedDocActions from "@/components/security/PinLockedDocActions";
import { useUploaderNames } from "@/hooks/useUploaderNames";
import { uploaderLabel } from "@/lib/uploaderName";

// Label map is the source of truth for *rendering* an existing document's
// badge — it must keep historical keys (form_603/form_604) so legacy records
// continue to display correctly. The dropdown options are a separate ordered
// list (DOC_TYPE_OPTIONS) below.
const DOC_TYPE_LABELS = {
  lic_601:                       "LIC 601 Identification and Emergency Information",
  lic_602:                       "LIC 602A Physician's Report",
  lic_603:                       "LIC 603A Resident Appraisal",
  lic_625:                       "LIC 625 Appraisal/Needs and Services Plan",
  lic_603_preplacement:          "LIC 603 Pre-Placement Appraisal",
  lic_604a:                      "LIC 604A Admission Agreement",
  insurance_card:                "Insurance Card",
  tb_test:                       "TB Test",
  house_rules:                   "House Rules",
  admission_agreement_addendum:  "Admission Agreement Addendum",
  cheema_packet:                 "Cheema Packet",
  form_603:                      "Form 603",
  form_604:                      "Form 604",
  rate_justification:            "Rate Justification Letter",
  mc_scorecard:                  "MC Scorecard",
  discharge_paperwork:           "Discharge Paperwork",
  poi_charity_letter:            "POI / Charity Letter",
  loa:                           "LOA / Authorization",
  sba:                           "SBA (Statement of Benefits Authorization)",
  sba_cover_sheet:               "SBA Cover Sheet (Bed Lease)",
  recuperative_agreement:        "Recuperative Agreement",
  income_packet:                 "Income Packet (Payee)",
  calaim_contract:               "CalAIM Contract",
  face_sheet:                    "Face Sheet",
  lic_603_personal_rights:       "LIC 603 Personal Rights",
  lic_621_personal_property:     "LIC 621 Personal Property & Valuables",
  lic_9158_telecommunications:   "LIC 9158 Telecommunications Device Notification",
  lic_627_emergency_consent:     "LIC 627 Consent For Emergency Medical Treatment",
  optional_fees_and_services:    "Optional Fees and Services",
  rate_change_addendum:          "Rate Change Addendum",
  drivers_license:               "Driver's License/ID Card",
  social_security_card:          "Social Security Card",
  ach_cc_form:                   "ACH / Credit Card Form",
  ssi_award_letter:              "SSI Award Letter",
  conservatorship_packet:        "Conservatorship Packet",
  payee_application:             "Payee Application",
  medication_list:               "Medication List",
  other:                         "Other",
};

// Grouped keys shown in the Upload dialog dropdown. form_603/form_604 are
// intentionally omitted — they're semantic duplicates of lic_603/lic_604a
// (see src/lib/trelloClassifier.js mapping "lic 603" → form_603).
const DOC_TYPE_GROUPS = [
  {
    label: "Admission Agreement",
    options: [
      "lic_604a",
      "admission_agreement_addendum",
      "house_rules",
      "optional_fees_and_services",
      "rate_change_addendum",
    ],
  },
  {
    label: "LIC Forms",
    options: [
      "lic_601",
      "lic_603_preplacement",
      "lic_603_personal_rights",
      "lic_603",
      "lic_621_personal_property",
      "lic_625",
      "lic_627_emergency_consent",
      "lic_9158_telecommunications",
    ],
  },
  {
    label: "MC Wrap / Conversion Packet",
    options: [
      "lic_602",
      "mc_scorecard",
      "poi_charity_letter",
      "rate_justification",
      "discharge_paperwork",
    ],
  },
  {
    label: "Agreements / Authorizations",
    options: [
      "sba",
      "sba_cover_sheet",
      "recuperative_agreement",
      "loa",
      "calaim_contract",
    ],
  },
  {
    label: "Income / Payee",
    options: [
      "ssi_award_letter",
      "payee_application",
    ],
  },
  {
    label: "Resident Records",
    options: [
      "face_sheet",
      "insurance_card",
      "drivers_license",
      "social_security_card",
      "tb_test",
      "medication_list",
      "conservatorship_packet",
    ],
  },
  {
    // PIN-locked: private bucket, server-side PIN (see src/lib/pinLockedDocTypes.js).
    label: "Sensitive",
    options: [
      "ach_cc_form",
    ],
  },
  {
    label: "Other",
    options: [
      "cheema_packet",
      "other",
    ],
  },
];

const DOC_TYPE_COLORS = {
  lic_601:                       "bg-blue-100 text-blue-700",
  lic_602:                       "bg-blue-100 text-blue-700",
  lic_603:                       "bg-indigo-100 text-indigo-700",
  lic_625:                       "bg-cyan-100 text-cyan-700",
  lic_603_preplacement:          "bg-sky-100 text-sky-700",
  lic_604a:                      "bg-violet-100 text-violet-700",
  insurance_card:                "bg-blue-100 text-blue-700",
  tb_test:                       "bg-cyan-100 text-cyan-700",
  house_rules:                   "bg-yellow-100 text-yellow-700",
  admission_agreement_addendum:  "bg-fuchsia-100 text-fuchsia-700",
  cheema_packet:                 "bg-fuchsia-100 text-fuchsia-700",
  form_603:                      "bg-purple-100 text-purple-700",
  form_604:                      "bg-purple-100 text-purple-700",
  rate_justification:            "bg-orange-100 text-orange-700",
  mc_scorecard:                  "bg-teal-100 text-teal-700",
  discharge_paperwork:           "bg-red-100 text-red-700",
  poi_charity_letter:            "bg-lime-100 text-lime-700",
  loa:                           "bg-emerald-100 text-emerald-700",
  sba:                           "bg-rose-100 text-rose-700",
  sba_cover_sheet:               "bg-rose-50 text-rose-700",
  recuperative_agreement:        "bg-slate-100 text-slate-700",
  face_sheet:                    "bg-amber-100 text-amber-700",
  lic_603_personal_rights:       "bg-indigo-100 text-indigo-700",
  lic_621_personal_property:     "bg-teal-100 text-teal-700",
  lic_9158_telecommunications:   "bg-violet-100 text-violet-700",
  lic_627_emergency_consent:     "bg-red-100 text-red-700",
  optional_fees_and_services:    "bg-orange-100 text-orange-700",
  rate_change_addendum:          "bg-pink-100 text-pink-700",
  drivers_license:               "bg-cyan-100 text-cyan-700",
  social_security_card:          "bg-red-100 text-red-700",
  calaim_contract:               "bg-green-100 text-green-700",
  ach_cc_form:                   "bg-red-100 text-red-700",
  ssi_award_letter:              "bg-lime-100 text-lime-700",
  conservatorship_packet:        "bg-slate-100 text-slate-700",
  payee_application:             "bg-emerald-100 text-emerald-700",
  medication_list:               "bg-sky-100 text-sky-700",
  other:                         "bg-gray-100 text-gray-600",
};

export default function DocumentsSection({ residentId }) {
  const qc = useQueryClient();
  const uploaderNames = useUploaderNames();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState({ document_name: "", document_type: "", file: null, pin: "" });
  const lockedUpload = isPinLockedDocType(form.document_type);
  const emptyForm = { document_name: "", document_type: "", file: null, pin: "" };

  const { data: documents = [], isLoading } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!form.document_type) throw new Error("Document type is required.");
      // PIN-locked types never use the public upload below: the edge function
      // checks the PIN, stores the file privately and writes the row itself.
      if (isPinLockedDocType(form.document_type)) {
        if (!form.file) throw new Error("A file is required for this document type.");
        if (form.pin.length !== PIN_LENGTH) throw new Error(`Enter your ${PIN_LENGTH}-digit PIN.`);
        setUploading(true);
        try {
          const res = await uploadPinLockedDoc(residentId, form.file, form.pin);
          if (!res?.success) throw new Error(describePinError(res));
          return res;
        } finally {
          setUploading(false);
        }
      }
      // Document Name is only a hard requirement for "Other"; for any other
      // type we fall back to the type's label so saved records always have
      // a non-empty name.
      if (form.document_type === "other" && !form.document_name) {
        throw new Error("Document name is required when type is Other.");
      }
      const effectiveName =
        form.document_name || DOC_TYPE_LABELS[form.document_type] || form.document_type;
      let file_url = "";
      if (form.file) {
        setUploading(true);
        try {
          const up = await uploadFileToSupabase(form.file, "uploadResidentDocument", { resident_id: residentId });
          if (!up.success) throw new Error(up.error || "Upload failed — no URL returned");
          file_url = up.file_url;
        } finally {
          setUploading(false);
        }
      }
      return base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: form.document_type,
        document_name: effectiveName,
        file_url,
        uploaded_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      setOpen(false);
      setForm(emptyForm);
      toast({ title: "Document uploaded" });
    },
    onError: (err) => {
      setUploading(false);
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (docId) => base44.entities.ResidentDocument.delete(docId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      toast({ title: "Document removed" });
    },
  });

  const sorted = [...documents].sort((a, b) => new Date(b.uploaded_at || b.created_date) - new Date(a.uploaded_at || a.created_date));

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">Documents</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            <Upload className="w-3.5 h-3.5 mr-1.5" />Upload
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : sorted.length === 0 ? (
          <p className="text-sm text-muted-foreground">No documents uploaded yet.</p>
        ) : (
          <div className="space-y-2">
            {sorted.map(doc => (
              <div key={doc.id} className="flex items-center gap-3 py-2 border-b last:border-0">
                <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium ${DOC_TYPE_COLORS[doc.document_type] || "bg-gray-100 text-gray-600"}`}>
                    {isSensitiveDocType(doc.document_type) && <Lock className="w-3 h-3" />}
                    {DOC_TYPE_LABELS[doc.document_type] || doc.document_type}
                  </span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {doc.uploaded_at ? format(new Date(doc.uploaded_at), "MMM d, yyyy") : "—"}
                    {doc.uploaded_by && ` · ${uploaderLabel(doc.uploaded_by, uploaderNames)}`}
                  </p>
                </div>
                {isPinLockedDocType(doc.document_type) ? (
                  // Locked: no file name, no link. Type + date only until the PIN is entered.
                  <div className="flex items-center gap-1 shrink-0">
                    <PinLockedDocActions
                      documentId={doc.id}
                      showDelete
                      onDeleted={() => qc.invalidateQueries({ queryKey: ["resident-docs", residentId] })}
                      viewClassName="inline-flex items-center justify-center h-7 w-7 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
                      deleteClassName="inline-flex items-center justify-center h-7 w-7 rounded-md hover:bg-accent text-destructive"
                    />
                  </div>
                ) : (<>
                <p className="text-xs text-muted-foreground truncate max-w-[40%] shrink min-w-0 text-right">
                  {doc.document_name}
                </p>
                <div className="flex items-center gap-1 shrink-0">
                  {doc.file_url && (
                    <SensitiveDocLink
                      documentType={doc.document_type}
                      documentId={doc.id}
                      residentId={residentId}
                      fileUrl={doc.file_url}
                      title="Open document"
                      className="inline-flex items-center justify-center h-7 w-7 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </SensitiveDocLink>
                  )}
                  <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive" onClick={() => deleteMutation.mutate(doc.id)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
                </>)}
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setForm(emptyForm); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Upload Document</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Document Type *</Label>
              <Select value={form.document_type} onValueChange={v => setForm({ ...form, document_type: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>
                  {DOC_TYPE_GROUPS.map(group => (
                    <SelectGroup key={group.label}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.options.map(val => (
                        <SelectItem key={val} value={val}>{DOC_TYPE_LABELS[val]}</SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {!lockedUpload && (
            <div>
              <Label>Document Name{form.document_type === "other" ? " *" : ""}</Label>
              <Input
                className="mt-1"
                placeholder={
                  form.document_type && form.document_type !== "other"
                    ? `Optional — defaults to "${DOC_TYPE_LABELS[form.document_type]}"`
                    : "e.g. LIC 602 - John Doe"
                }
                value={form.document_name}
                onChange={e => setForm({ ...form, document_name: e.target.value })}
              />
            </div>
            )}
            <div>
              <Label>{lockedUpload ? "File *" : "File (optional)"}</Label>
              <Input
                type="file"
                className="mt-1 cursor-pointer"
                accept={lockedUpload ? ".pdf,.png,.jpg,.jpeg" : ".pdf,.doc,.docx,.png,.jpg,.jpeg"}
                onChange={e => setForm({ ...form, file: e.target.files?.[0] || null })}
              />
            </div>
            {lockedUpload && (
              <div>
                <Label className="flex items-center gap-1"><Lock className="w-3 h-3" />Your PIN *</Label>
                <Input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={PIN_LENGTH}
                  className="mt-1 font-mono tracking-widest"
                  value={form.pin}
                  onChange={e => setForm({ ...form, pin: e.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH) })}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Stored privately. The file name is hidden; the file opens only with a PIN. PDF, PNG or JPEG, max 10 MB.
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={!form.document_type || (form.document_type === "other" && !form.document_name) || (lockedUpload && (!form.file || form.pin.length !== PIN_LENGTH)) || saveMutation.isPending || uploading}>
              {uploading ? "Uploading..." : saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}