import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Upload, ChevronDown, ChevronUp, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { getPrimaryProfile, aliasForProfile, isPrivatePayFull } from "@/lib/payerCanonical";

// Admission packet (signed LIC 604 bundle). Document types reuse the existing
// resident_document taxonomy from DocumentsSection (so packet uploads also show
// on the Documents tab and presence detection matches what the upload dropdown
// writes).
const ADMISSION_PACKET_DOCS = [
  { type: "lic_604a", label: "LIC 604A Admission Agreement" },
  { type: "admission_agreement_addendum", label: "Admission Agreement Addendum" },
  { type: "house_rules", label: "House Rules" },
  { type: "optional_fees_and_services", label: "Optional Fees and Services" },
  { type: "rate_change_addendum", label: "Rate Change Addendum" },
];

const COMBINED_PACKET_NAME_PREFIX = "Combined packet: ";

export default function AdmissionPacketSection({ residentId }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(null); // doc type currently uploading
  const [resolving, setResolving] = useState(false);
  const [showChecklist, setShowChecklist] = useState(false);

  const { data: resident } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => base44.entities.Resident.get(residentId),
    enabled: !!residentId,
  });

  const { data: documents = [] } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Same data-loading as the compliance WrapPacketSection: billing profiles +
  // payer aliases, then resolve the primary alias canonically (getPrimaryProfile
  // excludes secondary payers) for the packet variant heading.
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const primaryProfile = getPrimaryProfile(profiles, payerAliases);
  const primaryAlias = aliasForProfile(primaryProfile, payerAliases);

  // Applicability gate — same as the engine item: exclude legacy imports
  // (the ~200 imported existing residents). Decided off the resolved primary
  // profile's activation_mode, so the section only shows for new admissions.
  if (primaryProfile?.activation_mode === "existing_resident_import") return null;

  const variantLabel = isPrivatePayFull(primaryAlias) ? "Private Pay" : "Program-Funded";

  const presentTypes = new Set(documents.map(d => d.document_type));
  const lic604aPresent = presentTypes.has("lic_604a");

  const resolvedAt = resident?.admission_packet_resolved_at;
  const isResolved = !!resolvedAt;
  const resolvedBy = resident?.admission_packet_resolved_by || "";
  const isNoRecord = resolvedBy.includes("no record");

  // Upload one packet doc via the SAME path DocumentsSection uses, so it also
  // appears on the Documents tab.
  const handleUpload = async (docType, label, file) => {
    if (!file) return;
    setUploading(docType);
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload failed — no URL returned");
      await base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: docType,
        document_name: `${label} — ${file.name}`,
        file_url: up.file_url,
        uploaded_at: new Date().toISOString(),
      });
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      toast({ title: "Document uploaded" });
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(null);
    }
  };

  // One PDF that already contains every form in the packet. Stored once; each
  // checklist type that is still missing gets its own ResidentDocument row
  // pointing at the same file, so every row turns green and opens that file.
  // Types already on file are left alone. Also marks the packet signed.
  const handleCombinedUpload = async (file) => {
    if (!file) return;
    setUploading("combined");
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload failed — no URL returned");
      const uploaded_at = new Date().toISOString();
      for (const doc of ADMISSION_PACKET_DOCS) {
        if (presentTypes.has(doc.type)) continue;
        await base44.entities.ResidentDocument.create({
          resident_id: residentId,
          document_type: doc.type,
          document_name: `${COMBINED_PACKET_NAME_PREFIX}${doc.label} — ${file.name}`,
          file_url: up.file_url,
          uploaded_at,
        });
      }
      if (!isResolved) {
        await base44.entities.Resident.update(residentId, {
          admission_packet_resolved_at: uploaded_at,
          admission_packet_resolved_by: "signed — combined packet on file",
        });
        qc.invalidateQueries({ queryKey: ["residents"] });
        qc.invalidateQueries({ queryKey: ["residents", "by-id", residentId] });
      }
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      toast({ title: "Combined packet uploaded", description: "All 5 packet documents are marked complete." });
    } catch (err) {
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(null);
    }
  };

  const resolve = async (resolved_by) => {
    setResolving(true);
    try {
      await base44.entities.Resident.update(residentId, {
        admission_packet_resolved_at: new Date().toISOString(),
        admission_packet_resolved_by: resolved_by,
      });
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["residents", "by-id", residentId] });
      toast({ title: "Admission packet resolved" });
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setResolving(false);
    }
  };

  const completed = ADMISSION_PACKET_DOCS.filter(d => presentTypes.has(d.type)).length;
  const total = ADMISSION_PACKET_DOCS.length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <CardTitle className="text-base">Admission Packet — {variantLabel}</CardTitle>
          {isResolved ? (
            <Badge className="bg-green-100 text-green-700 border-green-300 border gap-1">
              <CheckCircle2 className="w-3 h-3" /> {isNoRecord ? "No record on file" : "Signed (on file)"}
            </Badge>
          ) : (
            <Badge className="bg-amber-100 text-amber-700 border-amber-300 border">
              Not signed — {completed}/{total} docs
            </Badge>
          )}
        </div>

        {isResolved && (
          <div className="mt-2 text-xs text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              {isNoRecord ? "No record on file" : "Signed (on file)"}
            </span>
            <button
              type="button"
              onClick={() => setShowChecklist(s => !s)}
              className="text-green-700 hover:text-green-900 font-medium flex items-center gap-1 shrink-0"
            >
              {showChecklist ? (<>Hide checklist <ChevronUp className="w-3 h-3" /></>) : (<>Show checklist <ChevronDown className="w-3 h-3" /></>)}
            </button>
          </div>
        )}
      </CardHeader>

      {/* Doc checklist + actions — hidden once resolved (toggle to view). */}
      <CardContent className={isResolved && !showChecklist ? "hidden" : ""}>
        <div className="space-y-2">
          {ADMISSION_PACKET_DOCS.map(doc => {
            const present = presentTypes.has(doc.type);
            const file = documents.find(d => d.document_type === doc.type);
            return (
              <div key={doc.type} className="flex items-center gap-3 py-1.5 border-b last:border-0">
                {present
                  ? <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
                  : <Circle className="w-4 h-4 text-muted-foreground/40 shrink-0" />}
                <span className={`text-sm ${present ? "text-foreground font-medium" : "text-muted-foreground"}`}>
                  {doc.label}
                </span>
                {present && file ? (
                  <span className="ml-auto text-xs text-muted-foreground truncate max-w-[140px]">{file.document_name}</span>
                ) : (
                  <label className="ml-auto shrink-0">
                    <input
                      type="file"
                      className="hidden"
                      disabled={uploading === doc.type}
                      onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; handleUpload(doc.type, doc.label, f); }}
                    />
                    <span className="inline-flex items-center gap-1 text-xs font-medium border rounded-md px-2 py-1 cursor-pointer hover:bg-muted">
                      <Upload className="w-3 h-3" />
                      {uploading === doc.type ? "Uploading…" : "Upload"}
                    </span>
                  </label>
                )}
              </div>
            );
          })}
        </div>

        {completed < total && (
          <label className="mt-3 flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 cursor-pointer hover:bg-muted">
            <input
              type="file"
              accept="application/pdf"
              className="hidden"
              disabled={uploading === "combined"}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; handleCombinedUpload(f); }}
            />
            <span className="text-sm">Were these all combined into one PDF?</span>
            <span className="inline-flex items-center gap-1 text-xs font-medium border rounded-md px-2 py-1 bg-background shrink-0">
              <Upload className="w-3 h-3" />
              {uploading === "combined" ? "Uploading…" : "Upload combined PDF"}
            </span>
          </label>
        )}

        {!isResolved && (
          <div className="pt-3 mt-1 space-y-2">
            <Button
              className="w-full bg-blue-600 hover:bg-blue-700 text-white"
              disabled={!lic604aPresent || resolving}
              onClick={() => resolve("signed — 604A on file")}
            >
              Mark admission packet signed
            </Button>
            {!lic604aPresent && (
              <p className="text-xs text-muted-foreground text-center">
                Upload the signed LIC 604A to enable.
              </p>
            )}
            <Button
              variant="outline"
              className="w-full"
              disabled={resolving}
              onClick={() => resolve("no record on file")}
            >
              No record on file / signed outside CRM
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
