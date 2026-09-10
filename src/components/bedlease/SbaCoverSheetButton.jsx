import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileSignature, Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { persistResidentDocsIdempotent } from "@/lib/residentDocs";
import {
  SBA_COVER_SHEET_DOC_TYPE,
  buildSbaCoverSheetModel,
  buildSbaCoverSheetPdf,
  isSpecialApprovedRate,
  money,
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
// SPECIAL APPROVED RATE: when the stored payout does not match the standard
// 60/70 calculation (a negotiated figure such as Laura Scott's $7,500), we stop
// and ask the user for the exact New SSC Rate, Total Monthly Resident Rate, and
// Resident Monthly Contribution to print. Those are passed to the model as
// overrides; nothing else on the sheet changes.
//
// The finished PDF is uploaded to the resident-documents bucket, recorded as a
// ResidentDocument so it shows up with the resident's other paperwork, and then
// handed to the browser as a download. Nothing is written to localStorage.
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
  // Special-approved-rate prompt state. `pending` holds everything needed to
  // rebuild the model once the user confirms the figures.
  const [pending, setPending] = useState(null);
  const [fields, setFields] = useState({ newSscRate: "", totalToFacility: "", residentPortion: "" });

  // Build the PDF, upload it, record it and download it. Shared by the normal
  // path and the override path.
  async function finalize(model, residentName) {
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
  }

  async function handleGenerate() {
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
      const previousRate = pickPreviousRate(rates, rate);
      const model = buildSbaCoverSheetModel({ rate, previousRate, residentName, homeName });
      if (model.error) {
        toast({ title: "Can't generate the cover sheet", description: model.error, variant: "destructive" });
        return;
      }

      // Negotiated payout → prompt for the exact figures, prefilled with the
      // standard-calc values as a starting point, before generating.
      if (isSpecialApprovedRate(rate)) {
        setFields({
          newSscRate: String(model.newSscRate ?? ""),
          totalToFacility: String(model.totalToFacility ?? ""),
          residentPortion: model.residentPortion == null ? "" : String(model.residentPortion),
        });
        setPending({ rate, previousRate, residentName, storedPayout: Number(rate.monthly_payout) });
        return;
      }

      await finalize(model, residentName);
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

  async function handleOverrideConfirm() {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const model = buildSbaCoverSheetModel({
        rate: pending.rate,
        previousRate: pending.previousRate,
        residentName: pending.residentName,
        homeName,
        overrides: {
          newSscRate: Number(fields.newSscRate),
          totalToFacility: Number(fields.totalToFacility),
          residentPortion: fields.residentPortion === "" ? null : Number(fields.residentPortion),
        },
      });
      if (model.error) {
        toast({ title: "Can't generate the cover sheet", description: model.error, variant: "destructive" });
        return;
      }
      await finalize(model, pending.residentName);
      setPending(null);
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

  const setField = (key) => (e) => setFields((f) => ({ ...f, [key]: e.target.value }));

  return (
    <>
      <Button size={size} variant={variant} className={className} onClick={handleGenerate} disabled={busy || !residentId}>
        {busy ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <FileSignature className="w-3.5 h-3.5 mr-1" />}
        {busy ? "Generating…" : label}
      </Button>

      <Dialog open={!!pending} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Special approved rate</DialogTitle>
            <DialogDescription>
              This resident's payout ({money(pending?.storedPayout)}) is a special approved rate, not the standard
              30/40 calculation. Enter the figures to print.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label htmlFor="sba-new-ssc-rate">New SSC Rate</Label>
              <Input id="sba-new-ssc-rate" type="number" inputMode="decimal" value={fields.newSscRate} onChange={setField("newSscRate")} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sba-total-rate">Total Monthly Resident Rate</Label>
              <Input id="sba-total-rate" type="number" inputMode="decimal" value={fields.totalToFacility} onChange={setField("totalToFacility")} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sba-resident-portion">Resident Monthly Contribution</Label>
              <Input id="sba-resident-portion" type="number" inputMode="decimal" value={fields.residentPortion} onChange={setField("residentPortion")} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)} disabled={busy}>Cancel</Button>
            <Button onClick={handleOverrideConfirm} disabled={busy}>
              {busy ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : null}
              Generate cover sheet
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
