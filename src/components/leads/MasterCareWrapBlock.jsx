import React, { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileText, Loader2, Send, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import StorageLink from "@/components/ui/StorageLink";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { useActor } from "@/hooks/useActor";
import { fetchSendLog } from "@/lib/mcReferralSendApi";
import { recordDecision, recordMcScore } from "@/lib/mcLongTermTrackApi";
import { mcLtTrackQueryKey } from "@/hooks/useMcLtTrack";
import { canOfferReferralTestMode, groupSends, lastRealSend, sendsOfKind } from "@/lib/mcReferralSend";
import {
  APPROVED_SBA_DOC_TYPE, isWrapStep, missingWrapDocs, wrapApprovalChecklist, wrapDocsOfType, pacificLocalInputNow, pacificLocalToIso, wrapBlockVisible, wrapSlots,
} from "@/lib/leadWrapPacket";
import { decisionStates, explainTrackError, formatPacificStamp, whoWhen } from "@/lib/mcLongTermTrackView";
import ReferralSendDialog from "@/components/leads/ReferralSendDialog";
import { SendLogGroup } from "@/components/leads/MasterCareReferralBlock";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// ─────────────────────────────────────────────────────────────────────────────
// MasterCare Long-Term card - the WRAP PACKET part: the uploads, the MasterCare Score check-off, the send and its log.
//
// Mounted by MasterCareLongTermCard, so it only exists when that card does (MC-LT lead AND one of the five track roles).
// At Submit Wrap Packet it offers the uploads, the check-off and the Send button; once Approved it is read-only.
// Everything that decides what is emailed lives in the edge function (packet "wrap"); this file never builds an address.
// ─────────────────────────────────────────────────────────────────────────────

function Slot({ slot, editable, uploading, onPick, onDelete, deletingId, lockedIds }) {
  const who = usePersonLabel();
  const ref = useRef(null);
  return (
    <div className="space-y-1 border-b border-border pb-2 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{slot.label}</span>
        <span className={`text-[10px] font-semibold uppercase ${slot.required ? "text-red-700" : "text-muted-foreground"}`}>
          {slot.required ? "Required" : "Optional"}
        </span>
        {slot.sent.length > 0 && <Check className="h-3.5 w-3.5 text-emerald-600" />}
        {editable && (
          <>
            <input
              ref={ref} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
              multiple={slot.multi}
              onChange={(e) => { const files = [...(e.target.files || [])]; e.target.value = ""; onPick(slot, files); }}
            />
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={uploading} onClick={() => ref.current?.click()}>
              {uploading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Upload className="mr-1 h-3 w-3" />}
              {slot.multi ? "Add file" : slot.sent.length ? "Replace" : "Upload"}
            </Button>
          </>
        )}
      </div>
      {slot.hint && editable && <p className="text-xs text-muted-foreground">{slot.hint}</p>}
      {slot.sent.length === 0 ? (
        <p className="text-xs italic text-muted-foreground">Nothing uploaded yet.</p>
      ) : (
        <ul className="space-y-0.5">
          {slot.sent.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-2 text-xs">
              <FileText className="h-3 w-3 text-muted-foreground" />
              <StorageLink value={d.file_url} className="text-teal-800 underline underline-offset-2">{d.document_name}</StorageLink>
              <span className="text-muted-foreground">
                {formatPacificStamp(d.uploaded_at) || ""}{d.uploaded_by ? ` by ${who(d.uploaded_by)}` : ""}
              </span>
              {editable && !lockedIds.has(d.id) && (
                <button
                  type="button" className="text-muted-foreground hover:text-red-700" title="Remove this file"
                  disabled={deletingId === d.id} onClick={() => onDelete(d)}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {slot.earlier.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {slot.earlier.length} earlier version{slot.earlier.length === 1 ? "" : "s"} kept as history.
        </p>
      )}
    </div>
  );
}

/** The MasterCare Score check-off: completed online from MasterCare's link, so the CRM records only that it was done. */
export function McScoreCheckOff({ track, names, editable, pending, error, onRecord }) {
  const [when, setWhen] = useState(() => pacificLocalInputNow());
  if (track?.mc_score_completed_at) {
    return (
      <p className="text-sm text-foreground">
        <Check className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />
        <span className="font-medium">MasterCare Score completed</span>
        {" "}{formatPacificStamp(track.mc_score_completed_at)}
        <span className="text-xs text-muted-foreground">
          {" "}(checked off {whoWhen(track.mc_score_completed_by, track.mc_score_recorded_at, names) || ""})
        </span>
      </p>
    );
  }
  if (!editable) return <p className="text-sm italic text-muted-foreground">MasterCare Score not checked off.</p>;
  const iso = pacificLocalToIso(when);
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-foreground">MasterCare Score</p>
      <p className="text-xs text-muted-foreground">
        The Score is filled in online from MasterCare&apos;s emailed link and cannot be emailed. Check it off here once it is done.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="datetime-local" className="h-8 w-auto text-sm" value={when}
          onChange={(e) => setWhen(e.target.value)} aria-label="When the MasterCare Score was completed (Pacific)"
        />
        <Button size="sm" variant="outline" disabled={!iso || pending} onClick={() => onRecord(iso)}>
          {pending ? "Saving..." : "Mark MasterCare Score completed"}
        </Button>
      </div>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

function ApprovalChecklist({ track, documents, uploading, onUpload, onWrapApproved, wrapApprovedPending, wrapApprovedError }) {
  const ref = useRef(null);
  const rows = wrapApprovalChecklist(track, documents);
  const sbaDocs = wrapDocsOfType(documents, APPROVED_SBA_DOC_TYPE);
  const approvedRecorded = !!track?.wrap_approved_at;
  // The same "Wrap approved" decision as the button near the top of the card, repeated here where people look for it.
  const wrapApproval = decisionStates(track).find((d) => d.kind === "wrap_approved");
  return (
    <div className="space-y-1.5 rounded-md bg-teal-50 px-3 py-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-teal-900">What is left</p>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.key} className="text-sm">
            <span className={r.done ? "text-emerald-700" : "text-foreground"}>
              {r.done ? <Check className="mr-1 inline h-3.5 w-3.5" /> : <span className="mr-1 inline-block w-3.5 text-center">&bull;</span>}
              {r.label}
            </span>
            {!r.done && <span className="block pl-5 text-xs text-muted-foreground">{r.hint}</span>}
            {!r.done && r.key === "approved" && wrapApproval && !wrapApproval.recordedAt && onWrapApproved && (
              <span className="mt-1 flex flex-wrap items-center gap-2 pl-5">
                <Button size="sm" disabled={!wrapApproval.allowed || wrapApprovedPending} onClick={onWrapApproved}>
                  {wrapApprovedPending ? "Recording..." : "Wrap approved"}
                </Button>
                {wrapApproval.reason && <span className="text-xs text-muted-foreground">{wrapApproval.reason}</span>}
                {wrapApprovedError && <span className="text-xs text-red-700">{wrapApprovedError}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
      <input
        ref={ref} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onUpload(f); }}
      />
      <Button size="sm" variant="outline" disabled={!approvedRecorded || uploading} onClick={() => ref.current?.click()}>
        {uploading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Upload className="mr-1 h-3 w-3" />}
        {sbaDocs.length ? "Replace approved SBA" : "Upload approved SBA"}
      </Button>
      {!approvedRecorded && <p className="text-xs text-muted-foreground">Turns on once 'Wrap approved' is recorded.</p>}
      {sbaDocs.map((d) => (
        <p key={d.id} className="text-xs"><FileText className="mr-1 inline h-3 w-3" />
          <StorageLink value={d.file_url} className="text-teal-800 underline underline-offset-2">{d.document_name}</StorageLink>
        </p>
      ))}
    </div>
  );
}

export default function MasterCareWrapBlock({ leadId, track, names }) {
  const qc = useQueryClient();
  const { documents, uploadMutation, deleteMutation } = useLeadDocuments(leadId);
  const { actorUserId } = useActor();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [uploadingType, setUploadingType] = useState(null);
  const [scoreError, setScoreError] = useState(null);

  const logQ = useQuery({
    queryKey: ["mc-lt-send-log", leadId],
    queryFn: () => fetchSendLog(leadId),
    enabled: !!leadId,
    staleTime: 15 * 1000,
  });
  const scoreM = useMutation({
    mutationFn: (iso) => recordMcScore(leadId, iso),
    onMutate: () => setScoreError(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: mcLtTrackQueryKey(leadId) }),
    onError: (e) => setScoreError(explainTrackError(e)),
  });

  const [wrapApprovedError, setWrapApprovedError] = useState(null);
  const wrapApprovedM = useMutation({
    mutationFn: () => recordDecision(leadId, "wrap_approved"),
    onMutate: () => setWrapApprovedError(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: mcLtTrackQueryKey(leadId) }),
    onError: (e) => setWrapApprovedError(explainTrackError(e)),
  });

  if (!wrapBlockVisible(track)) return null;

  const editable = isWrapStep(track);
  const sends = sendsOfKind(logQ.data, "wrap");
  const groups = groupSends(sends);
  const sent = lastRealSend(sends);
  const unfinished = groups.find((g) => !g.test_mode && !g.complete) || null;
  const slots = wrapSlots(documents);
  const missing = missingWrapDocs(documents);
  const docsById = new Map((documents || []).map((d) => [d.id, d]));
  // A file that went out in a send stays: the log links to it.
  const lockedIds = new Set(sends.flatMap((r) => r.document_ids || []));

  const onPick = async (slot, files) => {
    if (!files.length) return;
    setUploadingType(slot.type);
    try {
      for (const file of files) {
        await uploadMutation.mutateAsync({ file, document_type: slot.type, document_name: file.name });
      }
    } catch {
      // the hook already shows the toast
    } finally {
      setUploadingType(null);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-teal-200 bg-white px-3 py-2.5">
      <p className="text-xs font-bold uppercase tracking-wide text-teal-900">Wrap packet</p>

      <div className="space-y-2">
        {slots.map((slot) => (
          <Slot
            key={slot.type} slot={slot} editable={editable}
            uploading={uploadingType === slot.type}
            onPick={onPick}
            onDelete={(d) => deleteMutation.mutate(d.id)}
            deletingId={deleteMutation.isPending ? deleteMutation.variables : null}
            lockedIds={lockedIds}
          />
        ))}
      </div>

      <McScoreCheckOff
        track={track} names={names} editable={editable}
        pending={scoreM.isPending} error={scoreError} onRecord={(iso) => scoreM.mutate(iso)}
      />

      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={missing.length > 0} onClick={() => setDialogOpen(true)}>
            <Send className="mr-1.5 h-3.5 w-3.5" />
            {sent || unfinished ? "Preview and resend Wrap packet" : "Preview and send Wrap packet"}
          </Button>
          {missing.length > 0 && <span className="text-xs text-muted-foreground">Upload first: {missing.join(", ")}.</span>}
        </div>
      )}

      <ApprovalChecklist
        track={track} documents={documents}
        uploading={uploadingType === APPROVED_SBA_DOC_TYPE}
        onUpload={(file) => onPick({ type: APPROVED_SBA_DOC_TYPE }, [file])}
        onWrapApproved={() => wrapApprovedM.mutate()}
        wrapApprovedPending={wrapApprovedM.isPending}
        wrapApprovedError={wrapApprovedError}
      />

      {groups.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Wrap packet sends ({groups.length})
          </p>
          <ol className="space-y-2">
            {groups.map((g) => <SendLogGroup key={g.send_group} group={g} names={names} docsById={docsById} />)}
          </ol>
        </div>
      )}
      {logQ.isError && <p className="text-xs text-red-700">Could not load the send log.</p>}

      {editable && (
        <ReferralSendDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          leadId={leadId}
          canTest={canOfferReferralTestMode(actorUserId)}
          packet="wrap"
        />
      )}
    </div>
  );
}
