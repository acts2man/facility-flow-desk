import React, { useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle, Upload } from "lucide-react";
import { format } from "date-fns";
import { HOLD_REASON_LABELS, HOLD_DATE_FIELD_LABELS, isHoldFieldCorrection, isMasterCareRecuperative, isMasterCareLongTerm, computeDaysOut } from "@/lib/holdLogic";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { dischargeUrlsOf, buildAddDischargeUpdate, addedAtFromUrl } from "@/lib/holdDischargeDocs";
import StorageLink from "@/components/ui/StorageLink";
import HoldEventDialog from "./HoldEventDialog.jsx";

function HoldStatusBadge({ event }) {
  const canonical = (event.payer_alias_canonical || "").toLowerCase();
  const isRecuperative = isMasterCareRecuperative(canonical);
  const isLT = isMasterCareLongTerm(canonical);

  if (event.status === "returned") return <Badge variant="secondary">Returned</Badge>;
  if (event.status === "cancelled") return <Badge variant="outline">Cancelled</Badge>;

  const daysOut = computeDaysOut(event.hold_start);
  if (isRecuperative) {
    return daysOut < 1
      ? <Badge className="bg-blue-100 text-blue-800">MasterCare Recuperative — Full Rate</Badge>
      : <Badge className="bg-orange-100 text-orange-800">MasterCare Recuperative — $0 Billing</Badge>;
  }
  if (isLT) {
    const tier = daysOut <= 15 ? "100%" : daysOut <= 31 ? "50%" : "$0";
    return <Badge className="bg-purple-100 text-purple-800">MC Long Term — {tier}</Badge>;
  }
  return <Badge className="bg-amber-100 text-amber-800">On Hold (tracked)</Badge>;
}

// readOnly: the list only (the Administrator Overseer's Hold History tab). No Update / Edit Dates, Delete or discharge upload;
// she changes an active hold with the page's own Update Hold and Mark Returned buttons.
// canAddHoldPaperwork: on a read-only list, still offer "Add discharge document" on returned holds (append only).
export default function HoldHistory({ residentId, resident, billingProfiles = [], readOnly = false, canAddHoldPaperwork = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [selectedHold, setSelectedHold] = useState(null);
  const [uploadingFor, setUploadingFor] = useState(null);
  const fileInputRef = useRef(null);
  const addInputRef = useRef(null);
  const [addingFor, setAddingFor] = useState(null);
  const addTargetRef = useRef(null);

  // Append one or more files to a returned hold. Reads the hold fresh first so a file added a moment ago on another
  // device is kept, and writes only the list column.
  async function handleAddDischargeDocs(holdId, files) {
    if (!files?.length) return;
    setAddingFor(holdId);
    const uploaded = [];
    try {
      for (const file of files) {
        const res = await uploadFileToSupabase(file, 'uploadResidentDocument', { resident_id: residentId });
        if (!res.success) throw new Error(res.error || `Upload failed for ${file.name}`);
        uploaded.push(res.file_url);
      }
    } catch (err) {
      toast({ title: "Upload failed", description: uploaded.length ? `${uploaded.length} file(s) uploaded before the problem; they are saved below.${" "}${err.message}` : err.message, variant: "destructive" });
    }
    try {
      if (uploaded.length) {
        const fresh = (await base44.entities.ResidentHoldEvent.filter({ id: holdId }, "-hold_start", 1))?.[0];
        if (!fresh) throw new Error("Could not read this hold. Nothing was changed.");
        const wanted = buildAddDischargeUpdate(fresh, uploaded);
        const saved = await base44.entities.ResidentHoldEvent.update(holdId, wanted);
        // A write the database refuses can look like success: only say "added" once the saved row really lists every file.
        const savedUrls = saved?.discharge_document_urls || [];
        if (!wanted.discharge_document_urls.every((u) => savedUrls.includes(u))) {
          throw new Error("The database did not keep the new file on this hold. Nothing was changed; please tell the office.");
        }
        qc.invalidateQueries({ queryKey: ["hold-events", residentId] });
        toast({ title: uploaded.length === 1 ? "Discharge document added" : `${uploaded.length} discharge documents added`, description: "Earlier files are still there." });
      }
    } catch (err) {
      toast({ title: "Could not save the new file to this hold", description: err.message, variant: "destructive" });
    } finally {
      setAddingFor(null);
    }
  }

  async function handleDischargeUpload(holdId, file) {
    if (!file) return;
    setUploadingFor(holdId);
    try {
      const res = await uploadFileToSupabase(file, 'uploadResidentDocument', { resident_id: residentId });
      if (!res.success) throw new Error(res.error || 'Upload failed');
      const file_url = res.file_url;
      const now = new Date().toISOString();
      await base44.entities.ResidentHoldEvent.update(holdId, {
        discharge_document_url: file_url,
        discharge_pending_doc: false,
        discharge_doc_uploaded_at: now,
        return_notification_sent: false, // trigger return notification now
      });
      // Clear any compliance alerts for this hold
      const alerts = await base44.entities.ResidentAlert.filter({ source_hold_event_id: holdId, is_active: true });
      for (const alert of alerts) {
        await base44.entities.ResidentAlert.update(alert.id, { is_active: false, end_date: now.slice(0, 10) });
      }
      qc.invalidateQueries({ queryKey: ["hold-events", residentId] });
      toast({ title: "Discharge document uploaded", description: "Compliance follow-up cleared." });
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploadingFor(null);
    }
  }

  const { data: holdEvents = [], isLoading } = useQuery({
    queryKey: ["hold-events", residentId],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: residentId }, "-hold_start", 50),
    enabled: !!residentId,
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentHoldEvent.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hold-events", residentId] });
      toast({ title: "Hold event deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (isLoading) {
    return <div className="text-sm text-muted-foreground py-4">Loading hold history...</div>;
  }

  if (holdEvents.length === 0) {
    return <div className="text-sm text-muted-foreground py-4">No hold events recorded.</div>;
  }

  const fmt = (dt) => dt ? format(new Date(dt), "MMM d, yyyy h:mm a") : "—";

  return (
    <div className="space-y-3">
      {holdEvents.map((event) => {
        const daysOut = event.hold_end
          ? computeDaysOut(event.hold_start, event.hold_end)
          : event.status === "active" ? computeDaysOut(event.hold_start) : null;

        return (
          <div key={event.id} className="border rounded-lg p-4 space-y-2">
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-sm">
                    {HOLD_REASON_LABELS[event.hold_reason] || event.hold_reason}
                  </span>
                  <HoldStatusBadge event={event} />
                  {event.payer_name && (
                    <Badge variant="outline" className="text-xs">{event.payer_name}</Badge>
                  )}
                </div>
                <div className="text-xs text-muted-foreground">
                  Out: {fmt(event.hold_start)}
                  {event.hold_end && <> → Returned: {fmt(event.hold_end)}</>}
                  {daysOut !== null && <> ({daysOut.toFixed(1)} days)</>}
                </div>
              </div>
              <div className="flex gap-1">
                {!readOnly && (event.status === "active" || event.status === "returned") && (
                  <Button size="sm" variant="outline" onClick={() => { setSelectedHold(event); setUpdateDialogOpen(true); }}>
                    {event.status === "returned" ? "Edit Dates" : "Update"}
                  </Button>
                )}
                {!readOnly && <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive hover:bg-destructive/10"
                  onClick={() => { if (confirm("Delete this hold event?")) deleteMutation.mutate(event.id); }}
                >
                  Delete
                </Button>}
              </div>
            </div>

            {/* Status history chain — reason transitions AND date corrections.
                A correction entry carries {field, old_value, new_value,
                changed_by, changed_at} instead of a reason, so it renders as an
                attributable "corrected X -> Y" row. */}
            {event.hold_reason_history?.length >= 1 && (
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">History:</span>
                <div className="space-y-1.5">
                  {event.hold_reason_history.map((h, i) => (
                    isHoldFieldCorrection(h) ? (
                      <div key={i} className="flex items-start gap-2">
                        <Badge variant="outline" className="text-xs shrink-0 border-amber-400 text-amber-700">
                          Date corrected
                        </Badge>
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-xs">
                            <span className="font-medium">{HOLD_DATE_FIELD_LABELS[h.field] || h.field}</span>
                            {": "}
                            <span className="line-through text-muted-foreground">{fmt(h.old_value)}</span>
                            {" → "}
                            <span className="font-medium">{fmt(h.new_value)}</span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            by {h.changed_by || "unknown"}
                            {h.changed_at ? ` · ${fmt(h.changed_at)}` : ""}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div key={i} className="flex items-start gap-2">
                        <Badge variant="outline" className="text-xs shrink-0">{HOLD_REASON_LABELS[h.reason] || h.reason}</Badge>
                        <div className="min-w-0 space-y-0.5">
                          {h.changed_at && <span className="text-xs text-muted-foreground">{fmt(h.changed_at)}</span>}
                          {h.notes && <p className="text-xs whitespace-pre-wrap">{h.notes}</p>}
                        </div>
                      </div>
                    )
                  ))}
                </div>
              </div>
            )}

            {/* Notifications */}
            <div className="flex gap-2 flex-wrap">
              {event.notification_sent && (
                <span className="text-xs text-blue-600">✓ 48h notification sent {event.notification_sent_at ? fmt(event.notification_sent_at) : ""}</span>
              )}
              {event.return_notification_sent && (
                <span className="text-xs text-emerald-600">✓ Return notification sent</span>
              )}
            </div>

            {/* Discharge override warning banner */}
            {event.discharge_pending_doc && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-300">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800">⚠ Return completed without discharge documentation. Compliance follow-up required.</p>
                  <p className="text-xs text-amber-700 mt-0.5">
                    Override by: {event.discharge_override_by || "Unknown"} · Expected upload: {event.discharge_override_expected_date || "Not set"}
                  </p>
                  {event.discharge_override_notes && (
                    <p className="text-xs text-amber-700 italic mt-0.5">{event.discharge_override_notes}</p>
                  )}
                  {event.discharge_doc_reminders_sent?.length > 0 && (
                    <p className="text-xs text-amber-600 mt-0.5">Reminders sent: {event.discharge_doc_reminders_sent.join(", ")}</p>
                  )}
                  {!readOnly && <div className="mt-2">
                    <input
                      type="file"
                      ref={fileInputRef}
                      className="hidden"
                      onChange={e => handleDischargeUpload(event.id, e.target.files?.[0])}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs border-amber-400 text-amber-700 hover:bg-amber-100"
                      disabled={uploadingFor === event.id}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload className="w-3 h-3 mr-1" />
                      {uploadingFor === event.id ? "Uploading..." : "Upload Discharge Document"}
                    </Button>
                  </div>}
                </div>
              </div>
            )}

            {/* Discharge doc */}
            {(event.discharge_document_url || event.discharge_document_urls?.length > 0) && (
              <div className="flex items-center gap-2 flex-wrap">
                {event.discharge_doc_uploaded_at && (
                  <span className="flex items-center gap-1 text-xs text-emerald-600">
                    <CheckCircle className="w-3 h-3" /> Discharge doc uploaded · {format(new Date(event.discharge_doc_uploaded_at), "MMM d, yyyy")}
                  </span>
                )}
                {(() => {
                  const urls = dischargeUrlsOf(event);
                  return urls.map((u, i) => {
                    const added = addedAtFromUrl(u);
                    const newest = urls.length > 1 && i === urls.length - 1;
                    return (
                      <span key={u} className="inline-flex items-center gap-1">
                        <StorageLink value={u} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
                          {urls.length > 1 ? `View Discharge Document ${i + 1}` : "View Discharge Document"}
                        </StorageLink>
                        {added && <span className="text-xs text-muted-foreground">(added {format(added, "MMM d, yyyy h:mm a")}{newest ? " · newest" : ""})</span>}
                      </span>
                    );
                  });
                })()}
              </div>
            )}

            {/* Add another discharge file to a returned hold (append only) */}
            {event.status === "returned" && !event.discharge_pending_doc && (!readOnly || canAddHoldPaperwork) && (
              <div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={addingFor === event.id}
                  onClick={() => { addTargetRef.current = event.id; addInputRef.current?.click(); }}
                >
                  <Upload className="w-3 h-3 mr-1" />
                  {addingFor === event.id ? "Uploading..." : "Add discharge document"}
                </Button>
              </div>
            )}

            {/* Return notes */}
            {event.status === "returned" && event.return_notes && (
              <div className="text-xs">
                <span className="font-medium text-muted-foreground">Return notes: </span>
                <span className="whitespace-pre-wrap">{event.return_notes}</span>
              </div>
            )}

            {/* Notes */}
            {event.notes && (
              <div className="text-xs">
                <span className="font-medium text-muted-foreground">Notes: </span>
                <span className="whitespace-pre-wrap">{event.notes}</span>
              </div>
            )}
            {event.billing_impact_notes && (
              <p className="text-xs text-muted-foreground italic">Billing impact: {event.billing_impact_notes}</p>
            )}
          </div>
        );
      })}

      <input
        type="file"
        multiple
        ref={addInputRef}
        className="hidden"
        onChange={e => { const f = Array.from(e.target.files || []); e.target.value = ""; handleAddDischargeDocs(addTargetRef.current, f); }}
      />

      {!readOnly && selectedHold && (
        <HoldEventDialog
          open={updateDialogOpen}
          onOpenChange={setUpdateDialogOpen}
          mode="update"
          resident={resident}
          activeHoldEvent={selectedHold}
          billingProfiles={billingProfiles}
        />
      )}
    </div>
  );
}