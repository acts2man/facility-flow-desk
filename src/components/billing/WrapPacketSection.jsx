import React, { useRef, useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO, isWeekend } from "date-fns";
import {
  CheckCircle2, XCircle, Upload, Clock, Send, FileText, AlertTriangle, Plus, Trash2,
  ChevronDown, ChevronUp,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { useCanSendWrapPacket } from "@/hooks/useCanSendWrapPacket";
import { WRAP_PACKET_DOCS, resolveWrapPacketRecipient } from "@/lib/wrapPacket";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import StorageLink from "@/components/ui/StorageLink";

// Direct Supabase Storage upload via the shared helper (the old base64 ->
// base44.functions.invoke path is dead off-platform).
async function uploadToSupabase(residentId, file) {
  const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
  if (!up.success || !up.file_url) {
    throw new Error(up.error || "Upload returned no URL");
  }
  return up.file_url;
}

const OTHER_DOC_TYPE = "wrap_packet_other";

// ── Business days since a date (weekends excluded) ─────────────────────────
function businessDaysSince(dateStr) {
  if (!dateStr) return 0;
  const start = parseISO(dateStr);
  const today = new Date();
  let count = 0;
  const cur = new Date(start);
  while (cur < today) {
    cur.setDate(cur.getDate() + 1);
    if (!isWeekend(cur)) count++;
  }
  return count;
}

// The 5 required wrap-packet documents come from src/lib/wrapPacket.js.
// Aliased to WRAP_DOCS to minimize downstream diff.
const WRAP_DOCS = WRAP_PACKET_DOCS;

// ── Deadline badge ─────────────────────────────────────────────────────────
function DeadlineBadge({ moveInDate, submitted }) {
  if (!moveInDate) return null;
  if (submitted) return null;

  const bizDaysElapsed = businessDaysSince(moveInDate);
  const remaining = 5 - bizDaysElapsed;

  if (remaining < 0 || bizDaysElapsed >= 5) {
    return (
      <Badge className="bg-red-100 text-red-700 border-red-300 border font-semibold gap-1">
        <AlertTriangle className="w-3 h-3" /> OVERDUE
      </Badge>
    );
  }
  if (remaining <= 1) {
    return (
      <Badge className="bg-red-50 text-red-600 border-red-200 border gap-1">
        <Clock className="w-3 h-3" /> {remaining} business day{remaining !== 1 ? "s" : ""} remaining
      </Badge>
    );
  }
  if (remaining <= 3) {
    return (
      <Badge className="bg-amber-50 text-amber-700 border-amber-200 border gap-1">
        <Clock className="w-3 h-3" /> {remaining} business days remaining
      </Badge>
    );
  }
  return (
    <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 border gap-1">
      <Clock className="w-3 h-3" /> {remaining} business days remaining
    </Badge>
  );
}

// ── Single document row ────────────────────────────────────────────────────
function DocRow({ doc, existingDoc, residentId, onUploaded }) {
  const { toast } = useToast();
  const fileInputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const qc = useQueryClient();

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      toast({
        title: "File too large",
        description: "Maximum file size is 25MB.",
        variant: "destructive",
      });
      e.target.value = "";
      return;
    }
    setUploading(true);
    try {
      const file_url = await uploadToSupabase(residentId, file);
      const user = await base44.auth.me();

      // If doc already exists for this type, update it; otherwise create
      if (existingDoc) {
        await base44.entities.ResidentDocument.update(existingDoc.id, {
          file_url,
          document_name: file.name,
          uploaded_at: new Date().toISOString(),
          uploaded_by: user?.full_name || user?.email || "staff",
        });
      } else {
        await base44.entities.ResidentDocument.create({
          resident_id: residentId,
          document_type: doc.type,
          document_name: file.name,
          file_url,
          uploaded_at: new Date().toISOString(),
          uploaded_by: user?.full_name || user?.email || "staff",
        });
      }

      qc.invalidateQueries({ queryKey: ["wrap-packet-docs", residentId] });
      toast({ title: `${doc.label} uploaded` });
      onUploaded?.();
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const uploaded = !!existingDoc?.file_url;

  return (
    <div className="flex items-center justify-between py-2.5 px-3 rounded-lg border bg-card">
      <div className="flex items-center gap-2.5 min-w-0">
        {uploaded ? (
          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
        ) : (
          <XCircle className="w-4 h-4 text-red-400 shrink-0" />
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{doc.label}{!doc.required && <span className="ml-1 text-xs font-normal text-muted-foreground">(optional)</span>}</p>
          {uploaded && existingDoc?.document_name && (
            <p className="text-xs text-muted-foreground truncate">{existingDoc.document_name}</p>
          )}
        </div>
      </div>
      <div className="shrink-0 ml-3">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.PDF"
          className="hidden"
          onChange={handleFileChange}
        />
        <Button
          size="sm"
          variant={uploaded ? "outline" : "default"}
          className={`h-7 text-xs gap-1 ${uploaded ? "" : "bg-primary hover:bg-primary/90"}`}
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
        >
          <Upload className="w-3 h-3" />
          {uploading ? "Uploading…" : uploaded ? "Replace" : "Upload"}
        </Button>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────
// Props:
//   resident          — the Resident record (reads wrap_packet_* + sba_received_at)
//   primaryAlias      — resolved PayerAlias for the active primary BillingProfile (optional)
//   primaryProfile    — the active primary BillingProfile (optional; used for is_imported)
//   onResidentUpdated — callback after a successful submit
export default function WrapPacketSection({ resident, primaryAlias, primaryProfile, onResidentUpdated }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [submitting, setSubmitting] = useState(false);
  const [showChecklist, setShowChecklist] = useState(false);
  // The submit-wrap-packet function refuses every seat outside its role list; do not offer the send to those seats
  // (the rest of this card, uploads included, is unchanged for them).
  const canSend = useCanSendWrapPacket();

  const residentId = resident?.id;

  const { data: docs = [] } = useQuery({
    queryKey: ["wrap-packet-docs", residentId],
    queryFn: () => base44.entities.ResidentDocument.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Map document_type → most recent doc record
  const docMap = useMemo(() => {
    const map = {};
    for (const d of docs) {
      if (!map[d.document_type] || d.uploaded_at > map[d.document_type].uploaded_at) {
        map[d.document_type] = d;
      }
    }
    return map;
  }, [docs]);

  const uploadedDocs = WRAP_DOCS.map(d => docMap[d.type]).filter(Boolean).filter(d => d.file_url);
  // Only the required documents gate the send (owner decision 2026-12-15); optional ones are emailed when present.
  const requiredDocs = WRAP_DOCS.filter(d => d.required);
  const requiredUploaded = requiredDocs.filter(d => docMap[d.type]?.file_url).length;
  const allUploaded = requiredUploaded === requiredDocs.length;

  // "Other Documents" — unlimited, user-labeled, optional. Not counted toward
  // the 5-required progress bar / submit gate.
  const otherDocs = useMemo(
    () =>
      docs
        .filter(d => d.document_type === OTHER_DOC_TYPE && d.file_url)
        .sort((a, b) => (a.uploaded_at || "").localeCompare(b.uploaded_at || "")),
    [docs]
  );

  const [addOtherOpen, setAddOtherOpen] = useState(false);
  const [otherLabel, setOtherLabel] = useState("");
  const [otherFile, setOtherFile] = useState(null);
  const [otherSaving, setOtherSaving] = useState(false);
  const replaceInputRef = useRef(null);
  const [replacingId, setReplacingId] = useState(null);

  // ── Submit confirmation dialog state ──────────────────────────────────────
  // Operators must confirm the recipient before sending. Pre-populates with the
  // MC Long Term alias's wrap_packet_submission_email and lets the operator
  // override (for testing or special cases) before pressing Send.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmRecipient, setConfirmRecipient] = useState("");
  const [defaultRecipient, setDefaultRecipient] = useState("");
  const [defaultRecipientLoading, setDefaultRecipientLoading] = useState(false);
  const [defaultRecipientError, setDefaultRecipientError] = useState("");
  // External-submission acknowledgment — for packets sent OUTSIDE the CRM
  // (operator emailed/uploaded the packet to MasterCare directly). Writes
  // the same wrap_packet_submitted flag the alerts + auto-resolve + score
  // already read, so all three converge on a single signal.
  const [externalAckOpen, setExternalAckOpen] = useState(false);
  const [externalAckSubmitting, setExternalAckSubmitting] = useState(false);
  // "No record on file" honest bypass — for compliance cases where the wrap
  // packet was sent in the past (prior management's records lost) and no doc
  // is recoverable. Writes wrap_packet_resolved_at (the same field the
  // wizard's existing_resident_import + LT pre-stamp uses, and the same
  // field the auto-resolve loop reads). Distinct from "Submitted outside
  // CRM" because it does NOT claim a submission occurred — it acknowledges
  // documentation unavailability.
  const [noRecordOpen, setNoRecordOpen] = useState(false);
  const [noRecordSubmitting, setNoRecordSubmitting] = useState(false);

  const isValidEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((s || "").trim());

  // Resolve the current actor's display name (used in audit fields like
  // wrap_packet_submitted_by / wrap_packet_resolved_by). Falls back to
  // "Unknown" rather than throwing — these handlers must not abort on an
  // auth.me() failure.
  const resolveActorName = async () => {
    try {
      const me = await base44.auth.me();
      return me?.full_name || me?.display_name || me?.email || "Unknown";
    } catch {
      return "Unknown";
    }
  };

  const openConfirm = async () => {
    setConfirmOpen(true);
    setConfirmRecipient("");
    setDefaultRecipient("");
    setDefaultRecipientError("");
    setDefaultRecipientLoading(true);
    try {
      const email = await resolveWrapPacketRecipient(base44);
      if (email) {
        setDefaultRecipient(email);
        setConfirmRecipient(email);
      } else {
        setDefaultRecipientError("Could not determine default recipient. You must enter a recipient manually before sending.");
      }
    } catch (err) {
      setDefaultRecipientError(`Could not load default recipient: ${err.message}`);
    } finally {
      setDefaultRecipientLoading(false);
    }
  };

  const handleSaveOther = async () => {
    const label = otherLabel.trim();
    if (!label || !otherFile || !residentId) return;
    if (otherFile.size > 25 * 1024 * 1024) {
      toast({
        title: "File too large",
        description: "Maximum file size is 25MB.",
        variant: "destructive",
      });
      return;
    }
    setOtherSaving(true);
    try {
      const file_url = await uploadToSupabase(residentId, otherFile);
      const user = await base44.auth.me();
      await base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: OTHER_DOC_TYPE,
        document_name: label,
        file_url,
        uploaded_at: new Date().toISOString(),
        uploaded_by: user?.full_name || user?.email || "staff",
      });
      qc.invalidateQueries({ queryKey: ["wrap-packet-docs", residentId] });
      toast({ title: `${label} uploaded` });
      setAddOtherOpen(false);
      setOtherLabel("");
      setOtherFile(null);
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setOtherSaving(false);
    }
  };

  const handleReplaceOther = async (e) => {
    const file = e.target.files?.[0];
    const id = replacingId;
    e.target.value = "";
    setReplacingId(null);
    if (!file || !id) return;
    if (file.size > 25 * 1024 * 1024) {
      toast({
        title: "File too large",
        description: "Maximum file size is 25MB.",
        variant: "destructive",
      });
      return;
    }
    try {
      const file_url = await uploadToSupabase(residentId, file);
      const user = await base44.auth.me();
      await base44.entities.ResidentDocument.update(id, {
        file_url,
        uploaded_at: new Date().toISOString(),
        uploaded_by: user?.full_name || user?.email || "staff",
      });
      qc.invalidateQueries({ queryKey: ["wrap-packet-docs", residentId] });
      toast({ title: "Document replaced" });
    } catch (err) {
      toast({ title: "Replace failed", description: err.message, variant: "destructive" });
    }
  };

  const handleDeleteOther = async (id) => {
    try {
      await base44.entities.ResidentDocument.delete(id);
      qc.invalidateQueries({ queryKey: ["wrap-packet-docs", residentId] });
      toast({ title: "Document removed" });
    } catch (err) {
      toast({ title: "Delete failed", description: err.message, variant: "destructive" });
    }
  };

  const handleConfirmedSubmit = async () => {
    const recipient = (confirmRecipient || "").trim();
    if (!isValidEmail(recipient)) {
      toast({ title: "Invalid recipient", description: "Please enter a valid email address.", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      // submitWrapPacket auto-fetches the documents itself: the 5 standard
      // wrap-packet types plus every document_type='wrap_packet_other'
      // record. We pass resident_id and an explicit recipient_override that
      // captures whatever the operator confirmed in the dialog, plus the
      // current user so the edge function audit-stamps the real submitter.
      const submittedBy = await resolveActorName();
      const resp = await base44.functions.invoke("submitWrapPacket", {
        resident_id: residentId,
        recipient_override: recipient,
        submitted_by: submittedBy,
      });

      if (resp.data?.success) {
        const attachedCount = resp.data?.attachments_count ?? uploadedDocs.length;
        const sentTo = resp.data?.sent_to || recipient;
        toast({ title: "Wrap packet sent", description: `Sent to ${sentTo} — ${attachedCount} documents attached.` });
        setConfirmOpen(false);
        qc.invalidateQueries({ queryKey: ["residents"] });
        onResidentUpdated?.();
      } else {
        throw new Error(resp.data?.error || "Submission failed");
      }
    } catch (err) {
      toast({ title: "Submission failed", description: err.message, variant: "destructive" });
      // Dialog stays open so the operator can retry without re-uploading.
    } finally {
      setSubmitting(false);
    }
  };

  // ── External-submission acknowledgment ───────────────────────────────────
  // For packets submitted outside the CRM (operator emailed/uploaded the
  // packet to MasterCare directly). Sets the same wrap_packet_submitted
  // flag the in-CRM Submit button sets, so the score, alerts, and
  // auto-resolve all converge on a single signal.
  // NOTE: there is no Resident.wrap_packet_submitted_method field today —
  // the submission channel is encoded by stamping "(external ack)" into
  // wrap_packet_submitted_by. A dedicated method field would be a
  // separate Base44 schema op; flagged in the PR.
  const handleExternalAck = async () => {
    setExternalAckSubmitting(true);
    try {
      const actor = await resolveActorName();
      const now = new Date().toISOString();
      await base44.entities.Resident.update(residentId, {
        wrap_packet_submitted: true,
        wrap_packet_submitted_at: now,
        wrap_packet_submitted_by: `${actor} (external ack)`,
      });
      toast({ title: "Wrap packet marked submitted", description: "Recorded as submitted outside the CRM." });
      setExternalAckOpen(false);
      qc.invalidateQueries({ queryKey: ["residents"] });
      onResidentUpdated?.();
    } catch (err) {
      toast({ title: "Acknowledgment failed", description: err.message, variant: "destructive" });
    } finally {
      setExternalAckSubmitting(false);
    }
  };

  // ── "No record on file" honest bypass ───────────────────────────────────
  // Sets wrap_packet_resolved_at (NOT wrap_packet_submitted). This is the
  // compliance-clean path for legacy MasterCare residents whose original
  // wrap packet was sent in the past and the docs are no longer recoverable.
  // Auto-resolve in syncSystemHealthAlerts already reads this field; the new
  // mc_lt_wrap_packet_missing alert (PR #179) and the existing Recup
  // wrap_packet_due/overdue alerts both clear on it.
  //
  // FIELD FLAG: this handler writes a NEW Resident field, wrap_packet_resolved_by,
  // that does not exist in the current Base44 schema (mirrors the existing
  // wrap_packet_submitted_by but for the resolution flow). The write is
  // defensive — full payload first, fallback to wrap_packet_resolved_at only
  // if Base44 rejects the unknown field. Once the schema is added, the
  // compliance audit trail (who acknowledged each "no record" resolution)
  // becomes queryable.
  const handleNoRecordResolve = async () => {
    setNoRecordSubmitting(true);
    try {
      const actor = await resolveActorName();
      const now = new Date().toISOString();

      const fullPayload = {
        wrap_packet_resolved_at: now,
        wrap_packet_resolved_by: `${actor} (no record on file)`,
      };
      try {
        await base44.entities.Resident.update(residentId, fullPayload);
      } catch (fullErr) {
        // Likely cause: wrap_packet_resolved_by field not yet on the
        // Resident schema. Retry with just the timestamp so the alert
        // auto-resolves and the button does something useful even before
        // the guarded schema add runs.
        console.warn("[WrapPacketSection] full no-record payload rejected, retrying with timestamp only:", fullErr?.message);
        await base44.entities.Resident.update(residentId, {
          wrap_packet_resolved_at: now,
        });
      }

      toast({
        title: "Wrap packet marked resolved",
        description: "Recorded as resolved — no document on file. This is not a submission claim.",
      });
      setNoRecordOpen(false);
      qc.invalidateQueries({ queryKey: ["residents"] });
      onResidentUpdated?.();
    } catch (err) {
      toast({ title: "Resolve failed", description: err.message, variant: "destructive" });
    } finally {
      setNoRecordSubmitting(false);
    }
  };

  // ── Status derivation ─────────────────────────────────────────────────────
  // "Submitted" — wrap packet was sent through this app.
  // "Resolved"  — pending status was resolved (SBA received, or transitioned
  //               to Long-Term, or pre-stamped on import).
  // "Imported-already-wrapped" — imported resident already on MasterCare (the
  //               wizard pre-stamps wrap_packet_resolved_at + sba_received_at
  //               for these; this branch is the belt-and-braces fallback for
  //               legacy imports that pre-date the pre-stamp).
  const isSubmitted = !!resident?.wrap_packet_submitted;
  const isResolved  = !!resident?.wrap_packet_resolved_at;
  const aliasCanonical = (primaryAlias?.canonical || "").toLowerCase();
  const isMasterCarePrimary =
    aliasCanonical === "mastercare_recuperative" ||
    aliasCanonical === "mastercare_long_term";
  const isImportedAlreadyWrapped =
    primaryProfile?.activation_mode === "existing_resident_import" &&
    isMasterCarePrimary;
  const suppressSubmit = isSubmitted || isResolved || isImportedAlreadyWrapped;

  return (
    <Card className="border-blue-200 bg-blue-50/30">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-600" />
            <CardTitle className="text-sm font-semibold text-blue-900">Wrap Packet — MasterCare</CardTitle>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <DeadlineBadge moveInDate={resident?.move_in_date} submitted={suppressSubmit} />
            {isSubmitted ? (
              <Badge className="bg-emerald-100 text-emerald-700 border-emerald-300 border gap-1">
                <CheckCircle2 className="w-3 h-3" /> Submitted
              </Badge>
            ) : isResolved ? (
              <Badge className="bg-emerald-100 text-emerald-700 border-emerald-300 border gap-1">
                <CheckCircle2 className="w-3 h-3" /> Resolved
              </Badge>
            ) : isImportedAlreadyWrapped ? (
              <Badge className="bg-emerald-100 text-emerald-700 border-emerald-300 border gap-1">
                <CheckCircle2 className="w-3 h-3" /> Already Wrapped (Imported)
              </Badge>
            ) : (
              <Badge className="bg-red-100 text-red-700 border-red-300 border">
                Not Submitted
              </Badge>
            )}
          </div>
        </div>

        {suppressSubmit && (
          <div className="mt-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2 flex items-center justify-between gap-2">
            <span>
              {isSubmitted && (
                <>
                  Submitted on{" "}
                  {resident.wrap_packet_submitted_at
                    ? format(parseISO(resident.wrap_packet_submitted_at), "MMM d, yyyy 'at' h:mm a")
                    : "—"}{" "}
                  by <span className="font-semibold">{resident.wrap_packet_submitted_by || "—"}</span>
                </>
              )}
              {!isSubmitted && isResolved && (
                <>
                  Resolved on{" "}
                  {format(parseISO(resident.wrap_packet_resolved_at), "MMM d, yyyy")}
                  {resident.sba_received_at && " (SBA on file)"}
                </>
              )}
              {!isSubmitted && !isResolved && isImportedAlreadyWrapped && (
                <>Imported as already wrapped — no submission required.</>
              )}
            </span>
            <button
              type="button"
              onClick={() => setShowChecklist(s => !s)}
              className="text-emerald-700 hover:text-emerald-900 font-medium flex items-center gap-1 shrink-0"
            >
              {showChecklist ? (
                <>Hide checklist <ChevronUp className="w-3 h-3" /></>
              ) : (
                <>Show checklist <ChevronDown className="w-3 h-3" /></>
              )}
            </button>
          </div>
        )}
      </CardHeader>

      <CardContent className={`space-y-2 ${suppressSubmit && !showChecklist ? "hidden" : ""}`}>
        {/* Document checklist */}
        {WRAP_DOCS.map(doc => (
          <DocRow
            key={doc.type}
            doc={doc}
            existingDoc={docMap[doc.type]}
            residentId={residentId}
            onUploaded={() => qc.invalidateQueries({ queryKey: ["wrap-packet-docs", residentId] })}
          />
        ))}

        {/* Other Documents — optional, unlimited, user-labeled */}
        <div className="pt-3 mt-1 border-t border-blue-100">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold text-blue-900">Other Documents</p>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1"
              onClick={() => { setOtherLabel(""); setOtherFile(null); setAddOtherOpen(true); }}
            >
              <Plus className="w-3 h-3" />
              Add Other Document
            </Button>
          </div>
          {otherDocs.length === 0 ? (
            <p className="text-xs text-muted-foreground italic">
              None added. Optional — does not affect submission.
            </p>
          ) : (
            <div className="space-y-2">
              {otherDocs.map(d => (
                <div key={d.id} className="flex items-center justify-between py-2.5 px-3 rounded-lg border bg-card">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{d.document_name}</p>
                      {d.file_url && (
                        <StorageLink
                          value={d.file_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-muted-foreground truncate underline"
                        >
                          View file
                        </StorageLink>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 ml-3 flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      onClick={() => { setReplacingId(d.id); replaceInputRef.current?.click(); }}
                    >
                      <Upload className="w-3 h-3" />
                      Replace
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs gap-1 text-red-600 hover:text-red-700 hover:bg-red-50"
                      onClick={() => handleDeleteOther(d.id)}
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <input
            ref={replaceInputRef}
            type="file"
            accept=".pdf,.PDF"
            className="hidden"
            onChange={handleReplaceOther}
          />
        </div>

        {/* Progress bar */}
        <div className="pt-1">
          <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
            <span>{requiredUploaded} of {requiredDocs.length} required documents uploaded</span>
            {allUploaded && !isSubmitted && (
              <span className="text-emerald-600 font-medium">Ready to submit</span>
            )}
          </div>
          <div className="h-1.5 rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${allUploaded ? "bg-emerald-500" : "bg-primary"}`}
              style={{ width: `${(requiredUploaded / requiredDocs.length) * 100}%` }}
            />
          </div>
        </div>

        {/* Submit button — hidden once submitted / resolved / already-wrapped */}
        {!suppressSubmit && (
          <div className="pt-2 space-y-2">
            {canSend ? (
              <>
                <Button
                  className="w-full gap-2 bg-blue-600 hover:bg-blue-700 text-white"
                  disabled={!allUploaded || submitting || externalAckSubmitting || noRecordSubmitting}
                  onClick={openConfirm}
                >
                  <Send className="w-4 h-4" />
                  {submitting ? "Submitting…" : "Submit Wrap Packet to MasterCare"}
                </Button>
                {!allUploaded && (
                  <p className="text-xs text-muted-foreground text-center mt-1.5">
                    The LIC 602A, Rate Justification and POI must be uploaded before submitting
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground text-center">
                Sending the wrap packet from the CRM is not available for your role. Ask an administrator to send it.
              </p>
            )}
            {/* Secondary: acknowledge submission that happened OUTSIDE the CRM
                (operator emailed/uploaded directly). Same flag as the primary
                Submit path — alerts + score + auto-resolve all key on
                resident.wrap_packet_submitted. */}
            <Button
              variant="outline"
              className="w-full gap-2"
              disabled={submitting || externalAckSubmitting || noRecordSubmitting}
              onClick={() => setExternalAckOpen(true)}
            >
              Mark as Submitted (outside CRM)
            </Button>
            {/* Honest bypass for legacy residents whose original packet was
                sent in the past and is no longer recoverable. Distinct from
                "Submitted outside CRM" — explicitly does NOT claim a
                submission, just acknowledges documentation unavailability. */}
            <Button
              variant="outline"
              className="w-full gap-2"
              disabled={submitting || externalAckSubmitting || noRecordSubmitting}
              onClick={() => setNoRecordOpen(true)}
            >
              Mark Resolved — No Record on File
            </Button>
          </div>
        )}
      </CardContent>

      {/* Confirm Wrap Packet Submission dialog ─────────────────────────────
          Operators must confirm the recipient before send. Default comes
          from MC Long Term alias.wrap_packet_submission_email; editable for
          testing/special cases. */}
      <Dialog open={confirmOpen} onOpenChange={(v) => { if (!submitting) setConfirmOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm Wrap Packet Submission</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              <span className="text-muted-foreground">Resident: </span>
              <strong>{`${resident?.first_name || ""} ${resident?.last_name || ""}`.trim() || "—"}</strong>
            </p>
            <div>
              <p className="text-sm">This wrap packet will be sent to:</p>
              <Label className="text-xs text-muted-foreground mt-2 block">Recipient *</Label>
              <Input
                type="email"
                value={confirmRecipient}
                onChange={(e) => setConfirmRecipient(e.target.value)}
                placeholder={defaultRecipientLoading ? "Loading default recipient…" : "recipient@example.com"}
                disabled={defaultRecipientLoading || submitting}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Default recipient is MasterCare's long-term review team. Edit only if you need to send to a different address (e.g. testing).
              </p>
              {defaultRecipientError && (
                <p className="text-xs text-destructive mt-1">{defaultRecipientError}</p>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Documents to be attached ({uploadedDocs.length + otherDocs.length})</p>
              <ul className="text-xs mt-1 space-y-0.5">
                {WRAP_DOCS.filter(d => d.required || docMap[d.type]?.file_url).map(d => {
                  const rec = docMap[d.type];
                  return (
                    <li key={d.type} className="flex justify-between gap-2">
                      <span>{d.label}</span>
                      <span className="text-muted-foreground truncate max-w-[60%]">{rec?.document_name || "—"}</span>
                    </li>
                  );
                })}
                {otherDocs.map(d => (
                  <li key={d.id} className="flex justify-between gap-2">
                    <span>{d.document_name}</span>
                    <span className="text-muted-foreground italic">other</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={submitting}>Cancel</Button>
            <Button
              className="bg-blue-600 hover:bg-blue-700 text-white"
              onClick={handleConfirmedSubmit}
              disabled={submitting || defaultRecipientLoading || !isValidEmail(confirmRecipient)}
            >
              {submitting
                ? "Sending…"
                : isValidEmail(confirmRecipient)
                  ? `Send to ${confirmRecipient.trim()}`
                  : "Send"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Other Document dialog */}
      <Dialog open={addOtherOpen} onOpenChange={setAddOtherOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Other Document</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Document label *</Label>
              <Input
                placeholder="e.g. Care Plan Summary"
                value={otherLabel}
                onChange={(e) => setOtherLabel(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <Label>File (PDF) *</Label>
              <Input
                type="file"
                accept=".pdf,.PDF"
                onChange={(e) => setOtherFile(e.target.files?.[0] || null)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOtherOpen(false)} disabled={otherSaving}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveOther}
              disabled={!otherLabel.trim() || !otherFile || otherSaving}
            >
              {otherSaving ? "Uploading…" : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* External-submission acknowledgment confirmation ─────────────────────
          For packets sent outside the CRM. Marks the same wrap_packet_submitted
          flag the in-CRM Submit button sets. */}
      <Dialog open={externalAckOpen} onOpenChange={(v) => { if (!externalAckSubmitting) setExternalAckOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark Wrap Packet as Submitted</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              Confirm this wrap packet was submitted to MasterCare <strong>outside the CRM</strong>
              {" "}(emailed or uploaded directly).
            </p>
            <p className="text-xs text-muted-foreground">
              This records the resident as submitted and resolves any open
              wrap-packet alerts. Use the blue "Submit Wrap Packet to
              MasterCare" button above if you want the CRM to send the email.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setExternalAckOpen(false)} disabled={externalAckSubmitting}>
              Cancel
            </Button>
            <Button onClick={handleExternalAck} disabled={externalAckSubmitting}>
              {externalAckSubmitting ? "Saving…" : "Confirm Submitted"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* "No record on file" honest-bypass confirmation.
          Distinct from the "Submitted outside CRM" dialog — explicitly states
          this does NOT claim a submission. Compliance trail goes to
          wrap_packet_resolved_at + wrap_packet_resolved_by (defensive write
          — see handleNoRecordResolve). */}
      <Dialog open={noRecordOpen} onOpenChange={(v) => { if (!noRecordSubmitting) setNoRecordOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark Wrap Packet Resolved (No Record on File)</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              This marks the wrap packet <strong>resolved</strong> because no document
              is on record and none is recoverable.
            </p>
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              <strong>This is NOT a submission claim.</strong> Do not use this to record
              a submission that happened outside the CRM — use the "Mark as
              Submitted (outside CRM)" button above for that. Use this only when
              documentation is genuinely unavailable (e.g., legacy resident
              whose original packet records were lost).
            </p>
            <p className="text-xs text-muted-foreground">
              The resolution is recorded with your name and the current
              timestamp on the resident's compliance record. The alert will
              clear on the next sync.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoRecordOpen(false)} disabled={noRecordSubmitting}>
              Cancel
            </Button>
            <Button onClick={handleNoRecordResolve} disabled={noRecordSubmitting}>
              {noRecordSubmitting ? "Saving…" : "Confirm — No Record Available"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
