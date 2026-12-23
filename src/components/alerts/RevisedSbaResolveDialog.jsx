import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle, Upload, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { laDateOf } from "@/lib/dateLA";
import { useUploaderNames } from "@/hooks/useUploaderNames";
import { uploaderLabel } from "@/lib/uploaderName";
import {
  lastMoveInDate,
  formatSbaDate,
  revisedSbaResolveNotes,
  revisedSbaWaiverNotes,
  sortSbaDocuments,
  sbaLinkPatch,
  bedLeaseExitWaiverNotes,
  SBA_DOCUMENT_TYPE,
  SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE,
} from "@/lib/revisedSba";

/**
 * RevisedSbaResolveDialog — the Resolve action for a 'revised_sba_needed'
 * alert.
 *
 * GATED ON THE DOCUMENT, NOT A DATE. A revised SBA carries the SAME
 * authorization date as the original — only the facility changes — so no date
 * the user could type proves one exists. The proof is the signed document, so
 * this dialog links an `sba` ResidentDocument to the transfer it covers by
 * writing `resident.sba_revised_for_move_in` = that move_in_date. That is
 * exactly the column sync_revised_sba_alerts() auto-resolves on, so the alert
 * stays closed instead of coming back the next morning.
 *
 * The generic Resolve only stamps `system_alert.resolved_at`, which touches
 * nothing on the resident — which is how these alerts got stamped resolved with
 * a null resolved_notes and re-raised overnight, month after month.
 *
 * The secondary "Not needed — dismiss" path is the escape hatch for the case
 * MasterCare confirms no revised SBA is required. It records a waiver on the
 * resident (sba_transfer_waived_at/_by/_note), which the alert function also
 * honours, and demands a note explaining why.
 *
 * Props:
 *   open, onOpenChange — dialog control.
 *   alert     — the system_alert row (needs id, resident_id, facility_id).
 *   resident  — the Resident record, for the name in the body text.
 *   userEmail — current user's email, written to resolved_by / sba_revised_by.
 *   onResolved — called after both writes succeed.
 */
export default function RevisedSbaResolveDialog({
  open, onOpenChange, alert, resident, userEmail, onResolved,
}) {
  const qc = useQueryClient();
  const uploaderNames = useUploaderNames();
  const [selectedDocId, setSelectedDocId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [notes, setNotes] = useState("");
  const [dismissMode, setDismissMode] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const residentId = alert?.resident_id || null;
  const isBedLeaseExit = alert?.alert_type === SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE;

  // The resident's transfer history — the alert function keys off
  // MAX(move_in_date), so the dialog stamps the same value.
  const { data: moves = [] } = useQuery({
    queryKey: ["move-history", residentId],
    queryFn: () => base44.entities.MoveHistory.filter({ resident_id: residentId }),
    enabled: !!residentId && !!open,
  });

  // Shared cache key with the dashboards, so this rarely costs a fetch.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: !!open,
  });

  // Same cache key the Documents tab and Compliance tab use, so an upload here
  // shows up there without a refresh.
  const { data: allDocs = [], isLoading: docsLoading } = useQuery({
    queryKey: ["resident-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId && !!open,
  });

  const sbaDocs = useMemo(
    () => sortSbaDocuments((allDocs || []).filter(d => d.document_type === SBA_DOCUMENT_TYPE)),
    [allDocs],
  );

  const lastMoveIn = useMemo(() => lastMoveInDate(moves), [moves]);

  // Prefer the facility the alert was stamped with (mh.to_facility_id at raise
  // time); fall back to the destination on the latest move row.
  const facilityId = alert?.facility_id
    || [...moves].sort((a, b) => (a.move_in_date || "").localeCompare(b.move_in_date || "")).pop()?.to_facility_id
    || null;
  const facility = facilityId ? facilities.find(f => f.id === facilityId) : null;
  const facilityName = facility?.name || "their new facility";

  const residentName = resident
    ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "This resident"
    : "This resident";

  // Reset the form each time the dialog is opened for an alert.
  useEffect(() => {
    if (!open) return;
    setSelectedDocId("");
    setConfirmed(false);
    setNotes("");
    setDismissMode(false);
    setError(null);
    setUploading(false);
    setSubmitting(false);
  }, [open, alert?.id]);

  // Stamp the alert, when there is one. The Billing tab opens this same dialog
  // proactively — before the nightly job has raised anything — and passes an
  // alert with no id. There is nothing to stamp in that case; the resident
  // write above is the entire fix, and the function's auto-resolve branch will
  // close any alert that gets raised later.
  const resolveAlert = (resolvedNotes) => {
    if (!alert?.id) return Promise.resolve(null);
    return base44.entities.SystemAlert.update(alert.id, {
      resolved_at: new Date().toISOString(),
      resolved_by: userEmail || null,
      resolved_notes: resolvedNotes,
    });
  };

  // Upload a new signed SBA: bytes to the resident-documents bucket, then a
  // ResidentDocument row of type 'sba'. The new row is selected immediately so
  // the operator does not have to hunt for it in the list.
  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !residentId) return;
    if (file.size > 25 * 1024 * 1024) {
      setError("File too large — maximum size is 25MB.");
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success) throw new Error(up.error || "Upload failed — no URL returned");
      const doc = await base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: SBA_DOCUMENT_TYPE,
        document_name: file.name || "Revised SBA",
        file_url: up.file_url,
        uploaded_at: new Date().toISOString(),
        uploaded_by: userEmail || "staff",
      });
      await qc.invalidateQueries({ queryKey: ["resident-docs", residentId] });
      if (doc?.id) setSelectedDocId(doc.id);
    } catch (err) {
      setError(err?.message || "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const selectedDoc = sbaDocs.find(d => d.id === selectedDocId) || null;
  const canSave = !!selectedDocId && confirmed && !submitting && !uploading;

  const handleSave = async () => {
    if (!canSave) return;
    setSubmitting(true);
    setError(null);
    try {
      // ORDER MATTERS. The resident write is the fix; the alert write is the
      // bookkeeping. If the first throws we never reach the second, so the
      // alert stays open and the failure is visible instead of silent.
      //
      // sba_revised_for_move_in is a DATE column and move_in_date already
      // arrives as a plain 'YYYY-MM-DD' string — it is passed straight through
      // with no timezone math, which is the whole point of using a date here.
      // For a bed-lease exit only the document link is written: the transfer
      // columns (sba_revised_for_move_in) belong to the separate transfer alert.
      await base44.entities.Resident.update(residentId, sbaLinkPatch({
        alertType: alert?.alert_type,
        lastMoveIn,
        documentId: selectedDocId,
        userEmail,
        now: new Date().toISOString(),
      }));
      await resolveAlert(revisedSbaResolveNotes(selectedDoc?.document_name, notes));
      onResolved?.({ residentId, documentId: selectedDocId });
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not link the revised SBA. The alert was left open.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    const typed = notes.trim();
    if (!typed) {
      setError("Explain why no revised SBA is needed before dismissing.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // Same sequencing rule as Save: the waiver on the resident is what keeps
      // the alert from re-raising, so it has to land before the alert stamp.
      // A bed-lease-exit waiver lives on the alert only (resolved_by, time and
      // note): the resident waiver columns would also silence transfer alerts.
      if (!isBedLeaseExit) {
        await base44.entities.Resident.update(residentId, {
          sba_transfer_waived_at: new Date().toISOString(),
          sba_transfer_waived_by: userEmail || null,
          sba_transfer_waived_note: typed,
        });
      }
      await resolveAlert(isBedLeaseExit ? bedLeaseExitWaiverNotes(typed) : revisedSbaWaiverNotes(typed));
      onResolved?.({ residentId, documentId: null, dismissed: true });
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not record the waiver. The alert was left open.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Upload revised SBA</DialogTitle></DialogHeader>

        {isBedLeaseExit ? (
          <p className="text-sm text-muted-foreground">
            {residentName} moved from bed lease to an in-house placement. Upload the signed SBA for the
            in-house placement, or record why none is needed, to close this alert.
          </p>
        ) : (
        <p className="text-sm text-muted-foreground">
          {residentName} transferred to {facilityName} on {formatSbaDate(lastMoveIn)}. Upload the
          signed revised SBA naming {facilityName} to close this alert.
        </p>
        )}

        <div className="space-y-3">
          {!dismissMode && (
            <>
              <div>
                <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                  SBA on file
                </Label>
                {docsLoading ? (
                  <p className="text-xs text-muted-foreground mt-1">Loading documents…</p>
                ) : sbaDocs.length === 0 ? (
                  <p className="text-xs text-muted-foreground mt-1">
                    No SBA documents on file for this resident yet — upload the signed revised SBA below.
                  </p>
                ) : (
                  <RadioGroup
                    className="mt-1.5"
                    value={selectedDocId}
                    onValueChange={(v) => { setSelectedDocId(v); setError(null); }}
                    disabled={submitting}
                  >
                    {sbaDocs.map((doc) => (
                      <label
                        key={doc.id}
                        htmlFor={`sba-doc-${doc.id}`}
                        className="flex items-start gap-2.5 rounded-md border p-2 cursor-pointer hover:bg-accent"
                      >
                        <RadioGroupItem value={doc.id} id={`sba-doc-${doc.id}`} className="mt-0.5" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-sm font-medium truncate">
                            <FileText className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                            {doc.document_name || "Untitled"}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            Uploaded {formatSbaDate(laDateOf(doc.uploaded_at || doc.created_date))}
                            {doc.uploaded_by ? ` · ${uploaderLabel(doc.uploaded_by, uploaderNames)}` : ""}
                          </span>
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                )}
              </div>

              <div>
                <Label htmlFor="revised-sba-upload" className="cursor-pointer">
                  <span className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                    <Upload className="w-3.5 h-3.5" />
                    {uploading ? "Uploading…" : "Upload a new SBA"}
                  </span>
                </Label>
                <Input
                  id="revised-sba-upload"
                  type="file"
                  className="hidden"
                  disabled={uploading || submitting}
                  onChange={handleUpload}
                />
              </div>

              <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                <Checkbox
                  id="revised-sba-confirm"
                  className="mt-0.5"
                  checked={confirmed}
                  onCheckedChange={(v) => { setConfirmed(v === true); setError(null); }}
                  disabled={submitting}
                />
                <span>
                  I confirm this SBA names {facilityName}.{" "}
                  <span className="text-destructive">*</span>
                </span>
              </label>
            </>
          )}

          <div>
            <Label htmlFor="revised-sba-notes">
              Notes {dismissMode ? <span className="text-destructive">*</span> : "(optional)"}
            </Label>
            <Textarea
              id="revised-sba-notes"
              className="mt-1"
              rows={3}
              placeholder={dismissMode
                ? "Why is no revised SBA required? (e.g. MasterCare confirmed the original SBA covers the new facility)"
                : "Anything worth recording with this SBA"}
              value={notes}
              onChange={(e) => { setNotes(e.target.value); setError(null); }}
              disabled={submitting}
            />
          </div>

          {error && (
            <p className="text-xs text-destructive flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              <span>{error}</span>
            </p>
          )}

          {/* Escape hatch — deliberately a text link, not a button, so it reads
              as the exception it is rather than a peer of Save. */}
          {!dismissMode ? (
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={() => { setDismissMode(true); setError(null); }}
              disabled={submitting}
            >
              Not needed — dismiss
            </button>
          ) : (
            <div className="text-xs text-muted-foreground">
              {isBedLeaseExit
                ? "Dismissing records who, when and why on this alert instead of an SBA. Nothing on the resident changes."
                : "Dismissing records a waiver on the resident (who, when, and why) instead of a revised SBA, so the nightly check stops raising this alert for the current transfer. The next transfer raises it again."}{" "}
              <button
                type="button"
                className="underline underline-offset-2 hover:text-foreground"
                onClick={() => { setDismissMode(false); setError(null); }}
                disabled={submitting}
              >
                Upload a document instead
              </button>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          {dismissMode ? (
            <Button onClick={handleDismiss} disabled={submitting}>
              {submitting ? "Dismissing…" : "Dismiss alert"}
            </Button>
          ) : (
            <Button onClick={handleSave} disabled={!canSave}>
              {submitting ? "Saving…" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
