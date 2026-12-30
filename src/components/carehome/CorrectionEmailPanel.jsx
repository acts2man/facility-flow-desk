// Proof of correction by email, one panel per citation (owner rules 2026-12-29). The evaluator's address, the proof
// (photos, documents, signed training statements), a preview of the exact email, Send, and the whole back-and-forth
// with the evaluator. The database builds the email and decides who may use it (migration 20261230235500).
import React, { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, Camera, Paperclip, PenLine, Send, X, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import SignaturePad from "@/components/carehome/SignaturePad";
import { todayLA } from "@/lib/dateLA";
import { buildStatementPdf } from "@/lib/visitStatementPdf";
import { CORRECTION_STATUS_LABEL, looksLikeEmail, statementSentence, hasSacSeniorCare } from "@/lib/visitCorrectionEmail";
import {
  getCorrectionEmail, setCorrectionInspector, setCorrectionNote, addProofFiles, removeCorrectionFile,
  addSignedStatement, sendCorrectionEmail, recordCorrectionSent, signedFileUrl,
} from "@/lib/visitCorrectionEmailApi";

const fmtWhen = (ts) => ts ? new Date(ts).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

function StatementDialog({ open, onClose, data, onSaved, facilityId, visitId, deficiencyId }) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [signedOn, setSignedOn] = useState(todayLA());
  const [sig, setSig] = useState(null);
  const [busy, setBusy] = useState(false);
  const sentence = statementSentence(data?.statement_template, name);
  const save = async () => {
    setBusy(true);
    try {
      const blob = buildStatementPdf({
        homeName: data.home_name, licenseNumber: data.license_number, citationLabel: data.citation_label,
        sentence, personName: name.trim(), signedOn, signatureDataUrl: sig,
      });
      await addSignedStatement({ facilityId, visitId, deficiencyId, personName: name.trim(), signedOn, pdfBlob: blob });
      toast({ title: "Signed statement added" });
      setName(""); setSig(null);
      onSaved();
      onClose();
    } catch (e) {
      toast({ title: "The statement was not saved", description: e.message, variant: "destructive" });
    } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Signed training statement</DialogTitle></DialogHeader>
        {!data?.statement_template ? (
          <p className="text-sm">Add the section cited to this citation first (Edit the visit), so the statement can name it.</p>
        ) : (
          <div className="space-y-3 text-sm">
            <div>
              <label className="text-xs text-muted-foreground">Full name of the person signing</label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="First and last name" />
            </div>
            <p className="rounded-md bg-slate-50 p-2 font-medium">{sentence || data.statement_template.replace("{name}", "<name>")}</p>
            <div>
              <label className="text-xs text-muted-foreground">Signature</label>
              <SignaturePad onChange={setSig} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Date signed</label>
              <Input type="date" value={signedOn} max={todayLA()} onChange={e => setSignedOn(e.target.value)} />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !data?.statement_template || name.trim().length < 2 || !sig || !signedOn} onClick={save}>
            {busy ? "Saving..." : "Add statement"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function CorrectionEmailPanel({ visit, citation, facilityId }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [statement, setStatement] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingRecord, setPendingRecord] = useState(null); // resend id that went out but was not recorded
  const [email, setEmail] = useState(null);
  const [note, setNote] = useState(null);
  const [uploading, setUploading] = useState(false);
  const photoRef = useRef(null);
  const fileRef = useRef(null);
  const key = ["facility-visit-correction", citation.id];
  const q = useQuery({ queryKey: key, enabled: open, queryFn: () => getCorrectionEmail(citation.id) });
  const d = q.data;
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["facility-visits", facilityId] }); };
  const Chevron = open ? ChevronDown : ChevronRight;
  const emailValue = email ?? d?.to_email ?? "";
  const noteValue = note ?? d?.note ?? "";

  const saveEmail = async () => {
    if (email == null || email.trim() === (d?.to_email || "")) return;
    if (email.trim() && !looksLikeEmail(email)) { toast({ title: "That email address does not look right", variant: "destructive" }); return; }
    try { await setCorrectionInspector(visit.id, email.trim()); setEmail(null); refresh(); }
    catch (e) { toast({ title: "Not saved", description: e.message, variant: "destructive" }); }
  };
  const saveNote = async () => {
    if (note == null || note.trim() === (d?.note || "")) return;
    if (hasSacSeniorCare(note)) { toast({ title: "Take out Sacramento Senior Care from the note", variant: "destructive" }); return; }
    try { await setCorrectionNote(citation.id, note); setNote(null); refresh(); }
    catch (e) { toast({ title: "Not saved", description: e.message, variant: "destructive" }); }
  };
  const upload = async (files) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const r = await addProofFiles({ facilityId, visitId: visit.id, deficiencyId: citation.id, files });
      if (r.failed.length) toast({ title: `${r.failed.length} file(s) not added`, description: r.failed.map(f => `${f.name}: ${f.message}`).join("; "), variant: "destructive" });
      else toast({ title: `${r.added} file(s) added` });
      refresh();
    } finally { setUploading(false); }
  };
  const openFile = async (f) => {
    try { window.open(await signedFileUrl(f.storage_path), "_blank", "noopener"); }
    catch (e) { toast({ title: "Could not open the file", description: e.message, variant: "destructive" }); }
  };
  const doSend = async () => {
    setSending(true);
    try {
      const r = await sendCorrectionEmail(citation.id);
      if (r.recorded) {
        toast({ title: "Proof of correction sent", description: "The citation's task is complete. The evaluator's reply will show here." });
        setPreview(false);
      } else {
        setPendingRecord(r.resendId);
        toast({ title: "The email went out, but it was not marked sent yet", description: r.error, variant: "destructive" });
      }
      refresh();
    } catch (e) {
      toast({ title: "Not sent", description: e.message, variant: "destructive" });
    } finally { setSending(false); }
  };
  const retryRecord = async () => {
    try { await recordCorrectionSent(citation.id, pendingRecord); setPendingRecord(null); setPreview(false); refresh(); toast({ title: "Marked sent" }); }
    catch (e) { toast({ title: "Still not marked sent", description: e.message, variant: "destructive" }); }
  };

  const blockers = d?.blockers || [];
  return (
    <div className="rounded-md border border-sky-200 bg-white">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-2 p-2 text-left text-xs">
        <Chevron className="w-3.5 h-3.5" />
        <Mail className="w-3.5 h-3.5 text-sky-700" />
        <span className="font-medium">Proof of correction email</span>
        {d && <Badge variant="outline">{CORRECTION_STATUS_LABEL[d.status] || d.status}{d.sent_count > 1 ? ` (${d.sent_count} sent)` : ""}</Badge>}
      </button>
      {open && (
        <div className="space-y-3 border-t p-2 text-xs">
          {q.isLoading && <p className="text-muted-foreground">Loading...</p>}
          {q.error && <p className="text-red-700">{q.error.message}</p>}
          {d && (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label className="text-muted-foreground">Evaluator's email{d.inspector_name ? ` (${d.inspector_name})` : ""}</label>
                  <Input type="email" value={emailValue} onChange={e => setEmail(e.target.value)} onBlur={saveEmail} placeholder="name@dss.ca.gov" />
                </div>
                <div>
                  <p className="text-muted-foreground">Sent from</p>
                  <p className="pt-2">{d.from_email ? `${d.from_name || ""} <${d.from_email}>` : "This home's company has no address to send from"}</p>
                </div>
              </div>

              <div>
                <p className="text-muted-foreground mb-1">Proof attached ({(d.files || []).length})</p>
                <ul className="space-y-1">
                  {(d.files || []).map(f => (
                    <li key={f.document_id} className="flex items-center gap-2">
                      <button type="button" className="underline truncate" onClick={() => openFile(f)}>{f.file_name}</button>
                      <Badge variant="outline">{f.kind === "statement" ? "Signed statement" : f.kind === "photo" ? "Photo" : "Document"}</Badge>
                      <button type="button" aria-label={`Take ${f.file_name} off the email`} className="text-muted-foreground hover:text-red-700"
                        onClick={async () => { try { await removeCorrectionFile(citation.id, f.document_id); refresh(); } catch (e) { toast({ title: "Not removed", description: e.message, variant: "destructive" }); } }}>
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex flex-wrap gap-2">
                  <input ref={photoRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={e => { upload(e.target.files); e.target.value = ""; }} />
                  <input ref={fileRef} type="file" accept="image/*,application/pdf,.doc,.docx" multiple hidden onChange={e => { upload(e.target.files); e.target.value = ""; }} />
                  <Button size="sm" variant="outline" disabled={uploading} onClick={() => photoRef.current?.click()}><Camera className="w-3.5 h-3.5 mr-1" /> Photo</Button>
                  <Button size="sm" variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()}><Paperclip className="w-3.5 h-3.5 mr-1" /> Document</Button>
                  <Button size="sm" variant="outline" onClick={() => setStatement(true)}><PenLine className="w-3.5 h-3.5 mr-1" /> Signed training statement</Button>
                  {uploading && <span className="self-center text-muted-foreground">Uploading...</span>}
                </div>
              </div>

              <div>
                <label className="text-muted-foreground">Add a line to the message (optional)</label>
                <Textarea rows={2} value={noteValue} onChange={e => setNote(e.target.value)} onBlur={saveNote} maxLength={2000} />
              </div>

              {blockers.length > 0 && (
                <ul className="list-disc pl-4 text-amber-800">{blockers.map(b => <li key={b}>{b}</li>)}</ul>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setPreview(true)}><Send className="w-3.5 h-3.5 mr-1" /> Preview and send</Button>
                {pendingRecord && <Button size="sm" variant="outline" onClick={retryRecord}>Mark the sent email as sent</Button>}
              </div>

              {(d.messages || []).length > 0 && (
                <div className="space-y-2">
                  <p className="text-muted-foreground">Emails with the evaluator</p>
                  {d.messages.map(m => (
                    <div key={m.id} className={`rounded-md p-2 ${m.direction === "inbound" ? "bg-amber-50" : "bg-slate-50"}`}>
                      <p className="font-medium">{m.direction === "inbound" ? `From the evaluator (${m.from_email || ""})` : "Sent"} · {fmtWhen(m.created_at)}</p>
                      <p className="whitespace-pre-line text-slate-700">{m.body_text}</p>
                      {(m.attachments || []).length > 0 && <p className="text-muted-foreground">Attached: {m.attachments.join(", ")}</p>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      <Dialog open={preview} onOpenChange={(o) => !o && setPreview(false)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Preview: proof of correction</DialogTitle></DialogHeader>
          {d && (
            <div className="space-y-2 text-sm">
              <p><span className="text-muted-foreground">To:</span> {d.to_email || "-"}</p>
              <p><span className="text-muted-foreground">From:</span> {d.from_name} &lt;{d.from_email}&gt;</p>
              <p><span className="text-muted-foreground">Replies go to:</span> {d.reply_to}</p>
              <p><span className="text-muted-foreground">Subject:</span> {d.subject}</p>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md border bg-slate-50 p-3 font-sans text-sm">{d.body_text}</pre>
              <p className="text-muted-foreground">Attached: {(d.files || []).map(f => f.file_name).join(", ") || "nothing"}</p>
              {blockers.length > 0 && <ul className="list-disc pl-4 text-amber-800">{blockers.map(b => <li key={b}>{b}</li>)}</ul>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreview(false)}>Back</Button>
            <Button disabled={sending || !d || blockers.length > 0 || !!pendingRecord} onClick={doSend}>
              {sending ? "Sending..." : d?.sent_count ? "Send again" : "Send"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <StatementDialog open={statement} onClose={() => setStatement(false)} data={d} onSaved={refresh}
        facilityId={facilityId} visitId={visit.id} deficiencyId={citation.id} />
    </div>
  );
}
