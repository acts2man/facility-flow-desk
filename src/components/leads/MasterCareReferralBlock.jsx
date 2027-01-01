import React, { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ExternalLink, FileText, Loader2, Send, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import StorageLink from "@/components/ui/StorageLink";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { useActor } from "@/hooks/useActor";
import { fetchSendLog } from "@/lib/mcReferralSendApi";
import {
  REFERRAL_ADL_NOTE, REFERRAL_DOC_TYPE, canEditReferralForm, canOfferReferralTestMode, currentReferralDoc, earlierReferralDocs,
  groupSends, isReferralStep, sendsOfKind, lastRealSend, sendHeading, stageAllowsReferralSend,
} from "@/lib/mcReferralSend";
import { formatPacificStamp, whoWhen } from "@/lib/mcLongTermTrackView";
import ReferralSendDialog from "@/components/leads/ReferralSendDialog";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// ─────────────────────────────────────────────────────────────────────────────
// MasterCare Long-Term card - the REFERRAL part: the document, the send, the log.
//
// Mounted by MasterCareLongTermCard, so it only exists when that card does (MC-LT lead AND one of the five track roles).
// At Submit Referral Packet it shows the ADL requirement, the upload (replacing keeps the older rows) and the Send
// button; once the stage has passed it shows the log read-only. Everything that decides what is emailed lives in the
// edge function; this file never builds an address.
// ─────────────────────────────────────────────────────────────────────────────

function DocLinks({ part, docsById }) {
  const docs = (part.document_ids || []).map((id, i) => ({ id, name: part.document_names?.[i] || "referral", doc: docsById.get(id) }));
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs">
      {docs.map((d) => (
        d.doc?.file_url ? (
          <StorageLink
            key={d.id} value={d.doc.file_url}
            className="inline-flex items-center gap-1 text-teal-800 underline underline-offset-2"
          >
            <FileText className="h-3 w-3" />{d.name}<ExternalLink className="h-3 w-3" />
          </StorageLink>
        ) : (
          <span key={d.id} className="inline-flex items-center gap-1 text-muted-foreground"><FileText className="h-3 w-3" />{d.name}</span>
        )
      ))}
    </p>
  );
}

/** One send (one press of the button), with a line per email when it needed several. */
export function SendLogGroup({ group, names, docsById }) {
  const first = group.parts[0];
  return (
    <li className="border-b border-border pb-2 last:border-0">
      <p className="text-sm font-medium text-foreground">
        {sendHeading(group)}
        {group.test_mode && <Badge className="ml-2 border-0 bg-amber-100 text-amber-900 text-[10px]">TEST</Badge>}
        {!group.complete && <Badge className="ml-2 border-0 bg-red-100 text-red-800 text-[10px]">INCOMPLETE</Badge>}
      </p>
      <p className="text-xs text-muted-foreground">{whoWhen(group.sent_by, group.sent_at, names)}</p>
      <p className="mt-0.5 break-words text-xs text-muted-foreground">
        To {first.to_email}{first.cc_emails?.length ? ` \u00b7 CC ${first.cc_emails.join(", ")}` : ""}
      </p>
      {first.sender_note && <p className="break-words text-xs text-muted-foreground">Note: {first.sender_note}</p>}
      {group.parts.map((part) => (
        <div key={part.id} className="mt-0.5">
          <p className="break-words text-xs text-muted-foreground">
            {group.part_count > 1 ? `Email ${part.part_no} of ${group.part_count}: ` : "Subject: "}{part.subject}
          </p>
          <DocLinks part={part} docsById={docsById} />
        </div>
      ))}
      {!group.complete && (
        <p className="mt-0.5 text-xs text-red-700">
          Email {group.parts.length + 1} of {group.part_count} has not been sent. Press "Preview and resend" to continue from it.
        </p>
      )}
    </li>
  );
}

export default function MasterCareReferralBlock({ leadId, track, names }) {
  const who = usePersonLabel();
  const { documents, uploadMutation } = useLeadDocuments(leadId);
  const { actorUserId } = useActor();
  const fileRef = useRef(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const logQ = useQuery({
    queryKey: ["mc-lt-send-log", leadId],
    queryFn: () => fetchSendLog(leadId),
    enabled: !!leadId,
    staleTime: 15 * 1000,
  });
  // The same log holds the Wrap packet sends (kind 'wrap'); this block shows the referral's only.
  const sends = sendsOfKind(logQ.data, "referral");
  const groups = groupSends(sends);

  if (!stageAllowsReferralSend(track)) return null;

  const atStep = isReferralStep(track);
  const current = currentReferralDoc(documents);
  const earlier = earlierReferralDocs(documents);
  const sent = lastRealSend(sends);
  const unfinished = groups.find((g) => !g.test_mode && !g.complete) || null;
  const docsById = new Map((documents || []).map((d) => [d.id, d]));

  const onPick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    uploadMutation.mutate({ file, document_type: REFERRAL_DOC_TYPE, document_name: file.name });
  };

  return (
    <div className="space-y-3 rounded-lg border border-teal-200 bg-white px-3 py-2.5">
      <p className="text-xs font-bold uppercase tracking-wide text-teal-900">Referral packet</p>

      {atStep && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-sm text-amber-900">
          {REFERRAL_ADL_NOTE}
        </p>
      )}

      <div className="space-y-1">
        {current ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            <FileText className="h-4 w-4 text-muted-foreground" />
            <StorageLink value={current.file_url} className="font-medium text-teal-800 underline underline-offset-2">
              {current.document_name}
            </StorageLink>
            <span className="text-xs text-muted-foreground">
              uploaded {formatPacificStamp(current.uploaded_at) || ""}{current.uploaded_by ? ` by ${who(current.uploaded_by)}` : ""}
            </span>
          </p>
        ) : (
          <p className="text-sm italic text-muted-foreground">No referral document uploaded yet.</p>
        )}
        {earlier.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {earlier.length} earlier version{earlier.length === 1 ? "" : "s"} kept as history.
          </p>
        )}
      </div>

      {(atStep || groups.length > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx" onChange={onPick} />
          <Button
            size="sm" variant="outline" disabled={uploadMutation.isPending}
            onClick={() => fileRef.current?.click()}
          >
            {uploadMutation.isPending
              ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              : <Upload className="mr-1.5 h-3.5 w-3.5" />}
            {current ? "Replace referral document" : "Upload referral document"}
          </Button>
          {atStep && (
            <Button size="sm" variant="outline" asChild>
              {/* Same tab on every device: the form's Save and Back both return to this lead. A new tab on a phone
                  reloaded the whole CRM with no sign it was working, so people tapped again (2026-12-28: three taps). */}
              <Link to={`/documents?generator=mc_ecm_referral&lead=${leadId}`}>
                <FileText className="mr-1.5 h-3.5 w-3.5" />{canEditReferralForm(documents) ? "Edit the referral form" : "Fill out the referral form"}
              </Link>
            </Button>
          )}
          <Button size="sm" disabled={!current} onClick={() => setDialogOpen(true)}>
            <Send className="mr-1.5 h-3.5 w-3.5" />
            {sent || unfinished ? "Preview and resend" : "Preview and send"}
          </Button>
          {!current && <span className="text-xs text-muted-foreground">Upload the document first.</span>}
        </div>
      )}

      {groups.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Referral sends ({groups.length})
          </p>
          <ol className="space-y-2">
            {groups.map((g) => <SendLogGroup key={g.send_group} group={g} names={names} docsById={docsById} />)}
          </ol>
        </div>
      )}
      {logQ.isError && <p className="text-xs text-red-700">Could not load the send log.</p>}

      {atStep && (
        <ReferralSendDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          leadId={leadId}
          canTest={canOfferReferralTestMode(actorUserId)}
        />
      )}
    </div>
  );
}
