/**
 * Inline preview for one facility document.
 *
 * The facility-documents bucket is PRIVATE, so there is no URL to embed until
 * one is signed. The modal signs on open (and re-signs whenever the document
 * changes), renders PDFs in an iframe and images as an <img>, and falls back to
 * a download link for anything a browser will not display inline.
 *
 * Download uses a second, short-lived signed URL created with `download: true`
 * so the file saves under its original name rather than its storage key.
 */

import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, Download, FileText, Loader2 } from "lucide-react";
import {
  documentTypeLabel, formatFileSize, getDocumentSignedUrl, previewKind,
} from "@/lib/facilityDocumentsData";
import { fmtDate, fmtDateTime } from "@/components/carehome/operations/opsUi";

import { usePersonLabel } from "@/hooks/usePersonLabel";
export default function FacilityDocumentPreview({ doc, onClose }) {
  const who = usePersonLabel();
  const open = !!doc;
  const { toast } = useToast();
  const [url, setUrl] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!doc) { setUrl(""); setError(null); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUrl("");
    getDocumentSignedUrl(doc)
      .then(signed => { if (!cancelled) setUrl(signed); })
      .catch(err => { if (!cancelled) setError(err); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [doc]);

  const download = async () => {
    setDownloading(true);
    try {
      const signed = await getDocumentSignedUrl(doc, { download: true });
      const link = document.createElement("a");
      link.href = signed;
      link.rel = "noopener noreferrer";
      link.download = doc.file_name || "document";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      toast({ title: "Download failed", description: err.message, variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  };

  const kind = doc ? previewKind(doc) : "other";

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-5xl max-h-[92vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-base break-all pr-6">
            {doc?.title || doc?.file_name || "Document"}
          </DialogTitle>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{documentTypeLabel(doc?.document_type)}</span>
            {doc?.title && <span className="break-all">{doc.file_name}</span>}
            <span>{formatFileSize(doc?.file_size_bytes)}</span>
            {doc?.document_date && <span>Dated {fmtDate(doc.document_date)}</span>}
            {doc?.expiration_date && <span>Expires {fmtDate(doc.expiration_date)}</span>}
            <span>
              Uploaded {fmtDateTime(doc?.uploaded_at)}
              {doc?.uploaded_by_email ? ` by ${who(doc.uploaded_by_email)}` : ""}
            </span>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-[50vh] border border-border rounded-md overflow-hidden bg-muted/30">
          {loading ? (
            <div className="h-full min-h-[50vh] flex items-center justify-center text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" /> Preparing preview…
            </div>
          ) : error ? (
            <div className="h-full min-h-[50vh] flex flex-col items-center justify-center text-center p-6">
              <AlertTriangle className="w-6 h-6 text-destructive mb-2" />
              <p className="text-sm font-medium">This document could not be opened.</p>
              <p className="text-xs text-muted-foreground mt-1 break-words max-w-md">{error.message}</p>
            </div>
          ) : kind === "pdf" ? (
            <iframe
              src={url}
              title={doc?.file_name || "Document preview"}
              className="w-full h-full min-h-[65vh] bg-white"
            />
          ) : kind === "image" ? (
            <div className="h-full min-h-[50vh] flex items-center justify-center p-3 overflow-auto">
              <img
                src={url}
                alt={doc?.file_name || "Document"}
                className="max-w-full max-h-[70vh] object-contain"
              />
            </div>
          ) : (
            <div className="h-full min-h-[50vh] flex flex-col items-center justify-center text-center p-6">
              <FileText className="w-8 h-8 text-muted-foreground/50 mb-3" />
              <p className="text-sm font-medium">This file type cannot be previewed in the browser.</p>
              <p className="text-xs text-muted-foreground mt-1 break-all max-w-md">{doc?.file_name}</p>
              <Button size="sm" variant="outline" className="mt-4" onClick={download} disabled={downloading}>
                <Download className="w-3.5 h-3.5 mr-1" />
                {downloading ? "Preparing…" : "Download to open"}
              </Button>
            </div>
          )}
        </div>

        {doc?.notes && (
          <p className="text-xs text-muted-foreground whitespace-pre-wrap">{doc.notes}</p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={download} disabled={downloading || !doc}>
            <Download className="w-3.5 h-3.5 mr-1" />
            {downloading ? "Preparing…" : "Download"}
          </Button>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
