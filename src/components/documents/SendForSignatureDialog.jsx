// Send one generated admission form to PandaDoc for e-signature. The server says which people the form has signing
// spots for; staff type a name and email for each person who signs (leave a person blank and their spots stay blank
// lines for ink). Order of signing: resident, responsible party, administrator.
import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, PenLine } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { previewPacketSignature, previewSignature, sendForSignature, sendPacketForSignature } from "@/lib/esignApi";

const ROLE_LABEL = { resident: "Resident", responsible_party: "Responsible party", administrator: "Administrator" };
const KIND_LABEL = { signature: "signature", date: "date", initials: "initials" };

/** defaults: { resident?, responsible_party?, administrator? } each { name, email } to prefill. */
export default function SendForSignatureDialog({ open, onClose, source, documentId, documentIds, packetName, label, defaults = {}, onSent, generated }) {
  const packet = Array.isArray(documentIds) && documentIds.length > 0;
  const packetKey = packet ? documentIds.join(",") : "";
  const { toast } = useToast();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState({});
  const [resend, setResend] = useState(false);
  const [sender, setSender] = useState("");
  const [senderOk, setSenderOk] = useState(false);

  useEffect(() => {
    if (!open) return;
    setInfo(null); setError(""); setResend(false);
    setRec({ resident: { name: "", email: "" }, responsible_party: { name: "", email: "" }, administrator: { name: "", email: "" }, ...defaults });
    (packet ? previewPacketSignature({ source, documentIds, packetName }) : previewSignature({ source, documentId, generated })).then((i) => { setInfo(i); setSender(i.suggested_sender || ""); }).catch((e) => setError(e?.message || String(e)));
  }, [open, source, documentId, packetKey, generated]);

  const set = (role, field, v) => setRec((r) => ({ ...r, [role]: { ...(r[role] || {}), [field]: v } }));

  const send = async () => {
    setBusy(true); setError("");
    try {
      const recipients = {};
      for (const role of info.roles_present) recipients[role] = rec[role];
      const res = packet
        ? await sendPacketForSignature({ source, documentIds, packetName, recipients, resend, sender })
        : await sendForSignature({ source, documentId, recipients, resend, generated, sender });
      toast({ title: "Sent for signature", description: res.record_error || (packet ? "Each person gets one email with every form in it. The signed copy files here when everyone has signed." : "Each person gets an email with the link to sign. The signed copy files here when everyone has signed.") });
      onSent?.();
      onClose();
    } catch (e) {
      setError(e?.message || String(e));
      if (e?.alreadySent) setResend(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><PenLine className="w-4 h-4" /> Send for signature</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{label}</p>
        {packet && info?.forms && <p className="text-xs text-muted-foreground">One request with {info.forms.length} form{info.forms.length === 1 ? "" : "s"}: {info.forms.join(", ")}. Each person gets one email.</p>}
        {!info && !error && <div className="flex items-center gap-2 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Reading the form...</div>}
        {info && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Fill in each person who signs. Anyone left blank is skipped, and their spots stay blank lines on the form.
              They sign in this order: resident, responsible party, administrator.
            </p>
            {info.senders?.length > 0 && (
              <div className="border rounded-md p-2 space-y-1">
                <Label className="text-xs">Send as (the name on the signing emails)</Label>
                <select className="w-full border rounded-md h-9 px-2 text-sm bg-white" value={sender} onChange={(e) => { setSender(e.target.value); setSenderOk(false); }}>
                  {info.senders.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">Picked for you by the document: the home's company for admission forms, Sacramento Senior Care for recuperative program papers. Change it if needed.</p>
                <label className="flex items-start gap-2 text-xs pt-1">
                  <input type="checkbox" className="mt-0.5" checked={senderOk} onChange={(e) => setSenderOk(e.target.checked)} />
                  <span>I checked that <b>{info.senders.find((x) => x.id === sender)?.label || "this company"}</b> is the right company to send this from.</span>
                </label>
              </div>
            )}
            {info.choices > 0 && <p className="text-xs text-muted-foreground">The resident must pick accept or decline ({info.choices} choice{info.choices === 1 ? "" : "s"}) while signing.</p>}
            {info.blank_staff_choices?.length > 0 && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">Still blank: {info.blank_staff_choices.join("; ")}. The administrator can fill the boxes in while signing, and the resident the notice email and address. Fill them in Packet details first if you already know them.</p>}
            {info.roles_present.map((role) => (
              <div key={role} className="border rounded-md p-2 space-y-1">
                <p className="text-sm font-medium">{ROLE_LABEL[role]} <span className="text-xs font-normal text-muted-foreground">({[...new Set(info.spots[role])].map((k) => KIND_LABEL[k]).join(", ")})</span></p>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label className="text-xs">Name</Label><Input value={rec[role]?.name || ""} onChange={(e) => set(role, "name", e.target.value)} /></div>
                  <div><Label className="text-xs">Email</Label><Input type="email" value={rec[role]?.email || ""} onChange={(e) => set(role, "email", e.target.value)} /></div>
                </div>
              </div>
            ))}
          </div>
        )}
        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">{error}</p>}
        {resend && <label className="text-sm flex items-center gap-2"><input type="checkbox" checked readOnly /> Send again anyway</label>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={send} disabled={busy || !info || (info.senders?.length > 0 && !senderOk)}>{busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : null}{resend ? "Send again" : "Send for signature"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
