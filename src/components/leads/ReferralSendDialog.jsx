import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Paperclip } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { previewReferral, sendReferral } from "@/lib/mcReferralSendApi";
import { MAX_NOTE_CHARS, formatBytes, markedSentWarning, newSendId, sendBlocker, sendButtonLabel, sizeMeter, splitNotice } from "@/lib/mcReferralSend";
import { mcLtTrackQueryKey } from "@/hooks/useMcLtTrack";

// The preview the dialog shows is the SERVER'S answer (mc-referral-send, action "preview"): the recipient, the CC and
// the attachment are resolved there and never come from this component. The send button stays disabled until that
// answer is on screen, so what the person approves is what goes out.

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] gap-2 text-sm">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground pt-0.5">{label}</span>
      <div className="min-w-0 break-words text-foreground">{children}</div>
    </div>
  );
}

/** The total-size meter: how full an email is, and what happens when it is over. */
export function SizeMeter({ preview }) {
  const m = sizeMeter(preview.total_bytes, preview.limit_bytes, preview.part_count);
  return (
    <div className="space-y-1" data-testid="size-meter">
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full ${m.split ? "bg-amber-500" : "bg-teal-600"}`}
          style={{ width: `${m.pct}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">{m.text}</p>
    </div>
  );
}

/** Amber warning (never a block): the track already says "referral sent" but no send from the CRM is on file. */
export function ReferralMarkedSentNotice({ preview }) {
  const text = markedSentWarning(preview);
  if (!text) return null;
  return (
    <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="marked-sent-warning">
      {text}
    </p>
  );
}

/** The preview itself, as plain props, so it renders in a test without any fetching. */
export function ReferralPreviewBody({ preview }) {
  const parts = preview.parts || [];
  const first = parts[0];
  const notice = splitNotice(preview.part_count);
  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
      <Row label="To">{preview.to.join(", ")}</Row>
      <Row label="CC">{preview.cc.length ? preview.cc.join(", ") : <span className="text-muted-foreground">none</span>}</Row>
      <Row label="Reply-To">{preview.reply_to}</Row>
      {notice && <p className="rounded-md bg-amber-50 px-2 py-1.5 text-sm font-medium text-amber-900">{notice}</p>}
      {parts.map((part) => (
        <div key={part.part_no} className="space-y-2 border-t border-border pt-2 first:border-0 first:pt-0">
          <Row label={preview.part_count > 1 ? `Email ${part.part_no}` : "Subject"}>
            <span className="font-medium">{part.subject}</span>
          </Row>
          {part.part_no === first.part_no && (
            <Row label="Body"><pre className="whitespace-pre-wrap font-sans text-sm">{part.body}</pre></Row>
          )}
          <Row label="Attached">
            <ul className="space-y-0.5">
              {part.attachments.map((a) => (
                <li key={a.document_id} className="inline-flex items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5 text-muted-foreground" />
                  {a.name}
                  <span className="text-xs text-muted-foreground">({formatBytes(a.size_bytes)})</span>
                </li>
              ))}
            </ul>
          </Row>
        </div>
      ))}
      {preview.part_count > 1 && (
        <p className="text-xs text-muted-foreground">
          The body of each email is the same apart from the "email k of N" line.
        </p>
      )}
      <SizeMeter preview={preview} />
    </div>
  );
}

export default function ReferralSendDialog({ open, onOpenChange, leadId, canTest, packet = "referral" }) {
  const isWrap = packet === "wrap";
  const word = isWrap ? "Wrap packet" : "referral";
  const qc = useQueryClient();
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [debouncedNote, setDebouncedNote] = useState("");
  const [testMode, setTestMode] = useState(false);
  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [sendError, setSendError] = useState(null);
  // One id per opening of the dialog (and a new one whenever the test checkbox changes), reused by every press in between:
  // a retry of THIS send cannot email twice, and a test send never shares an id with a live send.
  const sendIdRef = useRef(newSendId());
  useEffect(() => { if (open) sendIdRef.current = newSendId(); }, [open]);

  useEffect(() => {
    if (!open) { setNote(""); setDebouncedNote(""); setTestMode(false); setResendConfirmed(false); setSendError(null); }
  }, [open]);

  // The server composes the body, so a typed note is sent for a fresh preview once typing pauses.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedNote(note), 500);
    return () => clearTimeout(t);
  }, [note]);

  const previewQ = useQuery({
    queryKey: ["mc-referral-preview", leadId, packet, debouncedNote, testMode],
    queryFn: () => previewReferral({ leadId, note: debouncedNote, testMode, packet }),
    enabled: !!open && !!leadId,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const preview = previewQ.data || null;
  // While the note is being typed the shown preview is behind the box: hold the button until it catches up.
  const previewCurrent = !!preview && debouncedNote === note && !previewQ.isFetching;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: mcLtTrackQueryKey(leadId) });
    qc.invalidateQueries({ queryKey: ["mc-lt-send-log", leadId] });
    qc.invalidateQueries({ queryKey: ["mc-referral-preview", leadId] });
  };

  const sendM = useMutation({
    mutationFn: () => sendReferral({
      leadId, note: debouncedNote, testMode, resend: resendConfirmed, packet,
      documentId: isWrap ? undefined : preview?.parts?.[0]?.attachments?.[0]?.document_id,
      documentIds: isWrap ? preview?.document_ids : undefined,
      sendId: sendIdRef.current,
    }),
    onMutate: () => setSendError(null),
    onSuccess: (res) => {
      refresh();
      if (res.record_error) {
        toast({ title: "Email sent - NOT recorded", description: res.record_error, variant: "destructive" });
      } else if (res.already_recorded) {
        toast({ title: "Already sent", description: "This send was already recorded. Nothing was emailed again." });
      } else {
        const many = res.part_count > 1 ? ` (${res.part_count} emails)` : "";
        toast({
          title: (res.test_mode ? "Test email sent to you" : `${isWrap ? "Wrap packet" : "Referral"} sent to MasterCare`) + many,
          description: `To ${res.sent_to.join(", ")}${res.cc?.length ? `, copy to ${res.cc.join(", ")}` : ""}.`,
        });
      }
      onOpenChange(false);
    },
    // A failure part-way leaves earlier emails logged: refresh the log, the track and the preview so the dialog
    // now offers to CONTINUE from the failed email.
    onError: (e) => { setSendError(e.message); refresh(); },
  });

  const alreadySent = !!preview?.already_sent;
  const blocker = sendBlocker({
    preview: previewCurrent ? preview : null, testMode, resendConfirmed, pending: sendM.isPending, word,
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!sendM.isPending) onOpenChange(v); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Send the {word} to MasterCare</DialogTitle>
          <DialogDescription>
            Review exactly what will be emailed. Nothing is sent until you press the button at the bottom.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1">
            <Label className="text-xs">Add a note to the email (optional)</Label>
            <Textarea
              rows={3}
              maxLength={MAX_NOTE_CHARS}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Anything MasterCare should know about this packet."
              disabled={sendM.isPending}
            />
          </div>

          {canTest && (
            <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <input
                type="checkbox" className="mt-1" checked={testMode} disabled={sendM.isPending}
                onChange={(e) => {
                  setTestMode(e.target.checked); setResendConfirmed(false);
                  // A test email and a live email are different sends: never let them share an id (and so a send group / key).
                  sendIdRef.current = newSendId();
                }}
              />
              <span>
                <strong>Owner test send.</strong> Email goes only to your own login address, with no copies, and
                nothing reaches MasterCare. It is still logged and stamps the track as a test.
              </span>
            </label>
          )}

          {previewQ.isLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />Preparing the preview...
            </p>
          )}
          {previewQ.isError && (
            <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{previewQ.error?.message || "Could not prepare the preview."}
            </p>
          )}
          {preview && (
            <>
              {preview.test_mode && <Badge className="border-0 bg-amber-100 text-amber-900">TEST - not sent to MasterCare</Badge>}
              <div className={previewCurrent ? "" : "opacity-60"}><ReferralPreviewBody preview={preview} /></div>
              {!testMode && <ReferralMarkedSentNotice preview={preview} />}
              {preview.resume && !testMode && (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  An earlier send stopped after email {preview.resume.parts_done} of {preview.resume.part_count}. Sending now
                  continues from email {preview.resume.parts_done + 1}; the emails already sent are not sent again.
                </p>
              )}
              {preview.stale_unfinished && !testMode && (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  An earlier send stopped after email {preview.stale_unfinished.parts_done} of {preview.stale_unfinished.part_count} and
                  cannot be continued (the documents changed). This sends the whole packet from the start.
                </p>
              )}
              {preview.test_mode && (
                <p className="text-xs text-muted-foreground">
                  A live send would go to {preview.intended_to}, with a copy to {preview.intended_cc.join(" and ")}.
                </p>
              )}
            </>
          )}

          {alreadySent && !testMode && (
            <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <input
                type="checkbox" className="mt-1" checked={resendConfirmed} disabled={sendM.isPending}
                onChange={(e) => setResendConfirmed(e.target.checked)}
              />
              <span>
                <strong>Resend.</strong> This {word} was already sent to MasterCare. Tick to send it again; the new
                send is logged as a separate row.
              </span>
            </label>
          )}

          {sendError && (
            <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{sendError}
            </p>
          )}
          {blocker && preview && !sendM.isPending && <p className="text-xs text-muted-foreground">{blocker}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={sendM.isPending}>Cancel</Button>
          <Button onClick={() => sendM.mutate()} disabled={!!blocker}>
            {sendButtonLabel({ testMode, alreadySent, pending: sendM.isPending })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
