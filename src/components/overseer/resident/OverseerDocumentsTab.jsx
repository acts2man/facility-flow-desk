// Overseer resident Documents tab (contract v1, Builder C).
// View: resident documents of the visible types only (src/lib/overseerDocumentRules.js), grouped by type.
// Never lists a PIN-locked type, Rate Justification Letter, POI / Charity Letter, SSA application or any money
// document, and never reads email attachments. Upload: visible types only, same writes as the existing
// Documents section (uploadFileToSupabase + ResidentDocument.create, month/year when that column exists).
import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { todayLA } from "@/lib/dateLA";
import { FileText, Image, ExternalLink, Upload } from "lucide-react";
import { OVERSEER_DOCUMENT_UPLOAD_ENABLED } from "@/lib/overseerDocumentPhase";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import { useToast } from "@/components/ui/use-toast";
import StorageLink from "@/components/ui/StorageLink";
import { MONTH_OPTIONS, yearOptions, resolveMonthYear, formatMonthYear } from "@/lib/documentMonthYear";
import {
  OVERSEER_VISIBLE_DOC_LABELS,
  filterOverseerDocuments,
  canOverseerUploadDocType,
  overseerUploadOptions,
} from "@/lib/overseerDocumentRules";

const isImage = (url) => /\.(png|jpe?g|gif|webp)$/i.test((url || "").split("?")[0]);

function Row({ name, url, extra }) {
  return (
    <StorageLink
      value={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-2 p-2 rounded-md hover:bg-accent transition-colors group w-full text-left"
    >
      {isImage(url) ? <Image className="w-4 h-4 text-blue-500 shrink-0" /> : <FileText className="w-4 h-4 text-red-500 shrink-0" />}
      <span className="text-xs text-foreground group-hover:text-primary flex-1 min-w-0 truncate">{name}</span>
      {extra ? <span className="text-[10px] text-muted-foreground shrink-0">{extra}</span> : null}
      <ExternalLink className="w-3 h-3 text-muted-foreground shrink-0 opacity-0 group-hover:opacity-100" />
    </StorageLink>
  );
}

/** Pure view: the two lists in, grouped visible rows out. Exported so a test can render it with plain props. */
export function OverseerDocumentsView({ residentDocs = [], careHomeFiles = [], onUpload }) {
  const visible = filterOverseerDocuments({ residentDocs, careHomeFiles });
  const groups = {};
  for (const d of visible.residentDocs) {
    const g = OVERSEER_VISIBLE_DOC_LABELS[d.document_type];
    (groups[g] ||= []).push({
      key: `rd_${d.id}`,
      name: d.document_name || "Untitled",
      url: d.file_url,
      extra: d.document_month_year ? formatMonthYear(d.document_month_year) : "",
    });
  }
  for (const f of visible.careHomeFiles) {
    const g = f.section_name || "Other";
    (groups[g] ||= []).push({ key: `chf_${f.id}`, name: f.file_name || "Untitled", url: f.file_url, extra: "" });
  }
  const total = Object.values(groups).reduce((n, rows) => n + rows.length, 0);

  return (
    <Card>
      <CardHeader className="pb-2 pt-3 px-4">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm">Documents ({total})</CardTitle>
          {onUpload && (
            <Button size="sm" variant="outline" onClick={onUpload}>
              <Upload className="w-3.5 h-3.5 mr-1.5" />Upload
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4 pt-0 space-y-3">
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">No documents on file.</p>
        ) : (
          Object.entries(groups).map(([name, rows]) => (
            <div key={name}>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">{name}</p>
              <div className="space-y-1">
                {rows.map((r) => <Row key={r.key} name={r.name} url={r.url} extra={r.extra} />)}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

const EMPTY = { document_type: "", document_name: "", file: null, month: "", year: "" };

export default function OverseerDocumentsTab({ resident }) {
  const residentId = resident?.id;
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState(EMPTY);

  // Same query keys as the existing Documents tab so an upload anywhere refreshes both.
  const { data: residentDocs = [], isLoading: l1 } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const { data: careHomeFiles = [], isLoading: l2 } = useQuery({
    queryKey: ["resident-documents", residentId],
    queryFn: () => base44.entities.CareHomeFile.filter({ primary_entity_type: "resident", primary_entity_id: residentId }),
    enabled: !!residentId,
  });
  // resident_document.document_month_year may not exist yet (frontend can ship before the migration).
  const { data: hasMonthYear = false } = useQuery({
    queryKey: ["resident-document-has-month-year"],
    queryFn: async () => {
      const { error } = await supabase.from("resident_document").select("document_month_year").limit(1);
      return !error;
    },
    staleTime: Infinity,
  });
  const monthYear = resolveMonthYear(form.month, form.year, { required: true });

  const saveMutation = useMutation({
    mutationFn: async () => {
      // The picker only offers uploadable types, but the rule is checked again here.
      if (!canOverseerUploadDocType(form.document_type)) throw new Error("This document type cannot be uploaded here.");
      if (!form.file) throw new Error("Choose a file.");
      if (form.document_type === "other" && !form.document_name.trim()) throw new Error("Document name is required when type is Other.");
      if (hasMonthYear && !monthYear.ok) throw new Error(monthYear.error);
      setUploading(true);
      let file_url;
      try {
        const up = await uploadFileToSupabase(form.file, "uploadResidentDocument", { resident_id: residentId });
        if (!up.success || !up.file_url) throw new Error(up.error || "Upload failed - no URL returned");
        file_url = up.file_url;
      } finally {
        setUploading(false);
      }
      return base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: form.document_type,
        document_name: form.document_name.trim() || OVERSEER_VISIBLE_DOC_LABELS[form.document_type],
        file_url,
        uploaded_at: new Date().toISOString(),
        ...(hasMonthYear ? { document_month_year: monthYear.value } : {}),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      setOpen(false);
      setForm(EMPTY);
      toast({ title: "Document uploaded" });
    },
    onError: (err) => toast({ title: "Upload failed", description: err.message, variant: "destructive" }),
  });

  // A stray tap outside the box must not drop a chosen file or typed name: only X or Cancel closes it, asking first.
  const uploadGuard = useDiscardGuard({
    dirty: !!(form.file || form.document_name.trim()),
    onDiscard: () => { setOpen(false); setForm(EMPTY); },
  });

  if (l1 || l2) {
    return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  const years = yearOptions(Number(todayLA().slice(0, 4)));
  const disabled = !form.document_type || !form.file || (hasMonthYear && !monthYear.ok)
    || (form.document_type === "other" && !form.document_name.trim()) || saveMutation.isPending || uploading;

  return (
    <>
      <OverseerDocumentsView residentDocs={residentDocs} careHomeFiles={careHomeFiles} onUpload={OVERSEER_DOCUMENT_UPLOAD_ENABLED ? () => setOpen(true) : undefined} />
      <Dialog open={open} onOpenChange={(v) => { if (!v) uploadGuard.requestClose(); else setOpen(v); }}>
        <DialogContent className="max-w-sm" {...BLOCK_OUTSIDE_CLOSE}>
          <DialogHeader><DialogTitle>Upload Document</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Document Type *</Label>
              <Select value={form.document_type} onValueChange={(v) => setForm({ ...form, document_type: v })}>
                <SelectTrigger className="mt-1" aria-label="Document type"><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>
                  {overseerUploadOptions().map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {hasMonthYear && (
              <div>
                <Label>Document Month/Year *</Label>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <Select value={form.month} onValueChange={(v) => setForm({ ...form, month: v })}>
                    <SelectTrigger aria-label="Document month"><SelectValue placeholder="Month" /></SelectTrigger>
                    <SelectContent>{MONTH_OPTIONS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                  </Select>
                  <Select value={form.year} onValueChange={(v) => setForm({ ...form, year: v })}>
                    <SelectTrigger aria-label="Document year"><SelectValue placeholder="Year" /></SelectTrigger>
                    <SelectContent>{years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
            )}
            <div>
              <Label>Document Name{form.document_type === "other" ? " *" : ""}</Label>
              <Input className="mt-1" placeholder="Optional - defaults to the type" value={form.document_name}
                onChange={(e) => setForm({ ...form, document_name: e.target.value })} />
            </div>
            <div>
              <Label>File *</Label>
              <Input type="file" className="mt-1 cursor-pointer" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                onChange={(e) => setForm({ ...form, file: e.target.files?.[0] || null })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={uploadGuard.requestClose}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={disabled}>
              {uploading ? "Uploading..." : saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {uploadGuard.prompt}
    </>
  );
}
