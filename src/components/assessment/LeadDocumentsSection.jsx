import React, { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Upload, FileText, ExternalLink, X } from "lucide-react";
import { WRAP_PACKET_TYPES } from "@/lib/wrapPacket";
import { PACKET_DOCUMENT_TYPES } from "@/lib/leadAdmissionPacket";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { ELIGIBILITY_PROOF_DOC_TYPE } from "@/lib/mcEligibilityProof";
import StorageLink from "@/components/ui/StorageLink";

// Clinical / other lead documents (separate from the Wrap Packet items). These
// are the docs the later follow-up step reads (H&P, med list, etc.).
const DOC_TYPES = [
  { value: "h_and_p", label: "H&P" },
  { value: "med_list", label: "Medication List" },
  { value: "other", label: "Other" },
];
const DOC_TYPE_LABELS = Object.fromEntries(DOC_TYPES.map(d => [d.value, d.label]));

export default function LeadDocumentsSection({ leadId }) {
  const { documents, uploadMutation, deleteMutation } = useLeadDocuments(leadId);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ document_type: "", document_name: "", file: null });

  // Default the name to the chosen file's name (editable).
  useEffect(() => {
    if (!open) setForm({ document_type: "", document_name: "", file: null });
  }, [open]);

  // Only show non-wrap-packet docs here; packet docs live in the Wrap Packet card.
  // MasterCare referral documents are managed on the MasterCare Long-Term card (replacing keeps history), so they are
  // not listed here, where a row can be deleted. The Anthem eligibility screenshot (shown on the
  // MasterCare Long-Term card) is kept out too, so the proof the track relied on is not deleted here.
  // Admission packet forms generated from the lead are listed on the Admission packet card.
  const otherDocs = documents.filter(d => !WRAP_PACKET_TYPES.includes(d.document_type) && d.document_type !== "mc_referral"
    && d.document_type !== ELIGIBILITY_PROOF_DOC_TYPE
    && !PACKET_DOCUMENT_TYPES.includes(d.document_type));

  const handleSave = () => {
    uploadMutation.mutate(
      { file: form.file, document_type: form.document_type, document_name: form.document_name },
      { onSuccess: () => setOpen(false) },
    );
  };

  const canSave = !!form.file && !!form.document_type && !uploadMutation.isPending;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <FileText className="w-4 h-4 text-primary" />Other Documents
            <Badge variant="outline" className="text-xs ml-1">{otherDocs.length}</Badge>
          </CardTitle>
          <Button size="sm" className="h-8 text-xs" onClick={() => setOpen(true)}>
            <Upload className="w-3.5 h-3.5 mr-1.5" />Upload
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-1">
        {otherDocs.length === 0 ? (
          <p className="text-xs text-muted-foreground italic py-2">No documents uploaded yet.</p>
        ) : (
          otherDocs.map(doc => (
            <div key={doc.id} className="flex items-center gap-2 py-1.5">
              <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
              <div className="flex-1 min-w-0">
                <StorageLink
                  value={doc.file_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-foreground hover:text-primary hover:underline truncate inline-flex items-center gap-1"
                >
                  <span className="truncate">{doc.document_name}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </StorageLink>
                <p className="text-xs text-muted-foreground">{DOC_TYPE_LABELS[doc.document_type] || doc.document_type}</p>
              </div>
              <button
                className="text-muted-foreground hover:text-destructive shrink-0"
                title="Remove document"
                onClick={() => deleteMutation.mutate(doc.id)}
                disabled={deleteMutation.isPending}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Upload Document</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <Label className="text-xs">Document Type *</Label>
              <Select value={form.document_type} onValueChange={(v) => setForm(p => ({ ...p, document_type: v }))}>
                <SelectTrigger className="h-11 text-base"><SelectValue placeholder="Select type" /></SelectTrigger>
                <SelectContent>
                  {DOC_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Document Name</Label>
              <Input
                className="h-11 text-base"
                value={form.document_name}
                onChange={(e) => setForm(p => ({ ...p, document_name: e.target.value }))}
                placeholder="Defaults to the file name"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">File *</Label>
              <Input
                type="file"
                className="text-base"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setForm(p => ({ ...p, file, document_name: p.document_name || file?.name || "" }));
                }}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={!canSave}>
              {uploadMutation.isPending ? "Uploading…" : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
