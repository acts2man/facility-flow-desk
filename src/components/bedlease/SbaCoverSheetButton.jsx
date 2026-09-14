import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileSignature, Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { persistResidentDocsIdempotent } from "@/lib/residentDocs";
import SbaSpecialRateOverrideDialog from "@/components/bedlease/SbaSpecialRateOverrideDialog";
import {
  SBA_COVER_SHEET_DOC_TYPE,
  buildSbaCoverSheetModel,
  buildSbaCoverSheetPdf,
  pickActiveWrappedRate,
  pickPreviousRate,
  sbaCoverSheetFilename,
} from "@/lib/sbaCoverSheet";

// Generate the SSC Bed Lease SBA Cover Sheet for one wrapped resident.
//
// Used from two places, both of which pass the same props:
//   • WrapResidentModal — on the confirmation step, right after a wrap saves
//   • BedLeaseDetail    — on the resident row, for any already-wrapped resident
//
// The rate and the resident name are ALWAYS re-fetched here rather than taken
// from the caller's cached lists. That keeps the sheet correct in the two cases
// where the caller's data is wrong or missing: immediately after a wrap (the
// page's rate query has not settled yet) and for a discharged resident (whom
// BedLeaseDetail filters out of its roster entirely).
//
// One path, no special cases: read the resident's active wrapped rate, build the
// model, generate the PDF. The finished PDF is uploaded to the resident-documents
// bucket, recorded as a ResidentDocument so it shows up with the resident's other
// paperwork, and then handed to the browser as a download. Nothing is written to
// localStorage.
export default function SbaCoverSheetButton({
  residentId,
  facilityId = null,
  homeName = "",
  className = "",
  size = "sm",
  variant = "outline",
  label = "Generate SBA Cover Sheet",
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  // Set only when the resident's active rate turns out to be negotiated (null
  // mc_portion/pp_portion) — carries what handleGenerate needs to resume once
  // the override dialog is confirmed.
  const [overridePrompt, setOverridePrompt] = useState(null);

  async function handleGenerate(override = null) {
    if (!residentId || busy) return;
    setBusy(true);
    try {
      // Resident name resolves through a plain id filter, so a discharged or
      // deceased resident still gets a named sheet.
      const [residentRows, rates] = await Promise.all([
        base44.entities.Resident.filter({ id: residentId }),
        base44.entities.BedLeasePayoutRate.filter({ resident_id: residentId }),
      ]);
      const resident = residentRows?.[0];
      const residentName = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim();

      const rate = pickActiveWrappedRate(rates, facilityId);
      const model = buildSbaCoverSheetModel({
        rate,
        previousRate: pickPreviousRate(rates, rate),
        residentName,
        homeName,
        override,
      });
      if (model.error) {
        if (model.negotiatedRateRequiresOverride && !override) {
          setOverridePrompt({ residentName, monthlyPayout: Number(rate?.monthly_payout) });
          return;
        }
        toast({ title: "Can't generate the cover sheet", description: model.error, variant: "destructive" });
        return;
      }

      const filename = sbaCoverSheetFilename(model);
      const blob = buildSbaCoverSheetPdf(model).output("blob");
      const file = new File([blob], filename, { type: "application/pdf" });

      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up?.success || !up?.file_url) {
        throw new Error(up?.error || "Upload failed");
      }

      await persistResidentDocsIdempotent(residentId, [
        {
          document_type: SBA_COVER_SHEET_DOC_TYPE,
          document_name: filename.replace(/\.pdf$/i, ""),
          file_url: up.file_url,
        },
      ]);

      // Hand the same bytes to the browser — no second fetch of the stored file,
      // so the download works even before the storage object is readable.
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(objectUrl);

      // Both surfaces that list a resident's documents: the Documents tab
      // (["resident-documents", id]) and the compliance page (["resident-docs", id]).
      qc.invalidateQueries({ queryKey: ["resident-documents", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });

      toast({
        title: "SBA Cover Sheet generated",
        description: `Saved to ${residentName || "the resident"}'s documents and downloaded.`,
      });
    } catch (err) {
      toast({
        title: "Couldn't generate the cover sheet",
        description: err?.message || String(err),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        size={size}
        variant={variant}
        className={className}
        onClick={() => handleGenerate()}
        disabled={busy || !residentId}
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <FileSignature className="w-3.5 h-3.5 mr-1" />}
        {busy ? "Generating…" : label}
      </Button>
      <SbaSpecialRateOverrideDialog
        open={!!overridePrompt}
        onOpenChange={(next) => { if (!next) setOverridePrompt(null); }}
        monthlyPayout={overridePrompt?.monthlyPayout}
        onConfirm={(override) => {
          setOverridePrompt(null);
          handleGenerate(override);
        }}
      />
    </>
  );
}
