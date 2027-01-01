// Download buttons for generated admission forms: each one as a Word file, or all of them combined into one PDF.
// Used under the results of the resident generator and of the lead packet card. See src/lib/packetPdf.js.

import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { Download, FileDown, Loader2, PenLine } from "lucide-react";
import { useCanSendWrapPacket } from "@/hooks/useCanSendWrapPacket";
import SendForSignatureDialog from "@/components/documents/SendForSignatureDialog";
import { checkSignedCopies } from "@/lib/esignApi";
import { downloadCombinedPdf, downloadDocx } from "@/lib/packetPdf";

/**
 * results: the edge function's per-form results; labels: form key -> label; name: person's name for the file names.
 * source ("resident" | "lead") + signDefaults ({ responsible_party?: {name,email}, ... }) turn on "Send for signature".
 */
export default function PacketDownloadButtons({ results, labels = {}, name, source, signDefaults, ownerId }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(null);
  const [signing, setSigning] = useState(null);
  const canSign = useCanSendWrapPacket() && !!source;
  // A saved form from the list has no status: only a failed or skipped run result is left out.
  const ok = (results || []).filter((r) => (r.status === undefined || r.status === "generated") && r.file_url);
  if (ok.length === 0) return null;

  const run = async (key, fn) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast({ variant: "destructive", title: "Download failed", description: e?.message || String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap gap-2 border-t pt-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!!busy}
        onClick={() => run("pdf", () => downloadCombinedPdf(ok.map((r) => ({ file_url: r.file_url, label: labels[r.form] || r.form })), `${name || "Admission"} admission packet`))}
      >
        {busy === "pdf" ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <FileDown className="w-3 h-3 mr-1" />}
        {ok.length > 1 ? `Download all ${ok.length} as one PDF` : "Download as PDF"}
      </Button>
      {ok.map((r) => (
        <Button
          key={r.form}
          size="sm"
          variant="ghost"
          disabled={!!busy}
          onClick={() => run(r.form, () => downloadDocx(r.file_url, `${labels[r.form] || r.form} ${name || ""}`))}
        >
          {busy === r.form ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <Download className="w-3 h-3 mr-1" />}
          {labels[r.form] || r.form} (Word)
        </Button>
      ))}
      {canSign && ok.length > 1 && (
        <Button size="sm" disabled={!!busy} onClick={() => setSigning({ ids: ok.map((r) => r.generated_form_id || r.id).filter(Boolean), label: `All ${ok.length} forms` })}>
          <PenLine className="w-3 h-3 mr-1" /> Send all {ok.length} for signature (one request)
        </Button>
      )}
      {canSign && ok.map((r) => {
        const docId = r.generated_form_id || r.id;
        return docId ? (
          <Button key={`sign-${r.form}`} size="sm" variant="outline" disabled={!!busy} onClick={() => setSigning({ id: docId, label: r.label || labels[r.form] || r.form })}>
            <PenLine className="w-3 h-3 mr-1" /> Send for signature: {labels[r.form] || r.form}
          </Button>
        ) : null;
      })}
      {canSign && ownerId && (
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => run("check-signed", async () => {
          const res = await checkSignedCopies(source === "lead" ? { leadId: ownerId } : { residentId: ownerId });
          toast({ title: res.filed ? `Signed copy filed (${res.filed})` : "Nothing signed yet", description: res.note || (res.checked ? "Checked PandaDoc." : "No documents are waiting for signatures.") });
        })}>
          {busy === "check-signed" ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <PenLine className="w-3 h-3 mr-1" />} Check for signed copy
        </Button>
      )}
      {signing && (
        <SendForSignatureDialog open onClose={() => setSigning(null)} source={source} documentId={signing.id} documentIds={signing.ids} packetName={`${name || "Admission"} admission packet`} generated label={`${signing.label} - ${name || ""}`} defaults={signDefaults} />
      )}
    </div>
  );
}
