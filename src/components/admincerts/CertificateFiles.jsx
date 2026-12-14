import React, { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileText, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { formatDateTimePT } from "@/lib/timezone";
import { makeLicensingAuthorLabel } from "@/lib/licensingItems";
import { listAuthorDirectory } from "@/lib/licensingItemsData";
import {
  listCertificateFiles, uploadCertificateObject, recordCertificateFile, openCertificateFile,
} from "@/lib/adminCertificatesData";
import {
  CERT_FILE_ACCEPT, CERT_FILE_HELP, validateCertFile, currentCertFile, sortCertFiles, formatFileSize,
} from "@/lib/adminCertFiles";
import { ADMIN_CERT_KEY, useInvalidateAdminCert } from "@/hooks/useAdminCertData";

/**
 * The certificate's file: upload, replace, open, and the history of every file uploaded for it.
 *
 * The bytes sit in a private bucket and open only through a 60-second signed link. Nothing is ever removed: replacing
 * adds a new file and marks the old one replaced. Who uploaded and when are stamped by the database.
 *
 * If the file reaches storage but its record does not save, the message says what is left in storage and offers
 * "Try saving the record again", which repeats only the record step (the file is not uploaded twice).
 */
export default function CertificateFiles({ person, certificate }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // { text, pending? }

  const { data: rows = [], isLoading, error: loadError } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "files", certificate.id],
    queryFn: () => listCertificateFiles(certificate.id),
    retry: false,
  });
  const ids = [...new Set(rows.map((r) => r.uploaded_by).filter(Boolean))].sort();
  const { data: dir } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "authors", ids.join(",")],
    queryFn: () => listAuthorDirectory(ids),
    enabled: ids.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const authorLabel = makeLicensingAuthorLabel(dir?.userById || {}, dir?.roleRows || []);

  const current = currentCertFile(rows);
  const ordered = sortCertFiles(rows);

  const saveRecord = async (pending) => {
    setBusy(true);
    try {
      await recordCertificateFile(pending);
      setProblem(null);
      toast({ title: pending.replacedPrevious ? "Certificate file replaced" : "Certificate file uploaded" });
    } catch (e) {
      setProblem({ text: e.message, pending });
    } finally {
      setBusy(false);
      invalidate();
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    const invalid = validateCertFile(file);
    if (invalid) { setProblem({ text: invalid }); return; }
    setProblem(null);
    setBusy(true);
    let pending;
    try {
      pending = await uploadCertificateObject(certificate.id, file);
    } catch (e) {
      setBusy(false);
      setProblem({ text: e.message });
      return;
    }
    await saveRecord(pending);
  };

  const open = async (row) => {
    try {
      await openCertificateFile(row);
    } catch (e) {
      toast({ title: "Could not open the file", description: e.message, variant: "destructive" });
    }
  };

  return (
    <section className="rounded-md border p-3 space-y-2" data-testid="certificate-files" aria-label="Certificate file">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-medium">Certificate file</span>
          {!isLoading && !loadError && (
            <span className="text-muted-foreground"> · {current ? current.file_name : "No file uploaded yet"}</span>
          )}
        </div>
        {!loadError && (
          <div className="flex gap-2">
            {current && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => open(current)}>
                <ExternalLink className="w-3.5 h-3.5" /> View certificate
              </Button>
            )}
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy || isLoading || !!problem?.pending} onClick={() => inputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" /> {busy ? "Uploading…" : current ? "Replace file" : "Upload file"}
            </Button>
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              accept={CERT_FILE_ACCEPT}
              aria-label="Choose a certificate file"
              data-testid="certificate-file-input"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; handleFile(f); }}
            />
          </div>
        )}
      </div>

      {loadError && <p className="text-xs text-muted-foreground">Certificate files are not available right now.</p>}

      {!loadError && (
        <p className="text-xs text-muted-foreground">
          {CERT_FILE_HELP} Replacing keeps the earlier file in the history below.{" "}
          {person?.staff_id
            ? "The current file also shows as a View certificate link on this person's staff page."
            : "This person has no staff record, so the file shows on this tab only."}
        </p>
      )}

      {problem && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800 space-y-2" data-testid="certificate-file-problem">
          <p>{problem.text}</p>
          {problem.pending && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => saveRecord(problem.pending)}>Try saving the record again</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setProblem(null)}>Dismiss</Button>
            </div>
          )}
        </div>
      )}

      {certificate.certificate_file_url && (
        <p className="text-xs">
          An older link was saved on this certificate:{" "}
          <a className="text-primary hover:underline" href={certificate.certificate_file_url} target="_blank" rel="noopener noreferrer">open the older link</a>
        </p>
      )}

      {ordered.length > 0 && (
        <ul className="divide-y text-sm" data-testid="certificate-file-history" aria-label="File history">
          {ordered.map((r) => (
            <li key={r.id} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" className="inline-flex items-center gap-1.5 text-primary hover:underline text-left" onClick={() => open(r)}>
                <FileText className="w-3.5 h-3.5 shrink-0" /> {r.file_name}
              </button>
              <span className="text-xs text-muted-foreground">{formatFileSize(r.size_bytes)}</span>
              <span className="text-xs text-muted-foreground">
                Uploaded {formatDateTimePT(r.uploaded_at)} PT by {authorLabel(r.uploaded_by)}
              </span>
              {r.is_current
                ? <Badge variant="outline" className="bg-emerald-50 text-emerald-800 border-emerald-200">Current</Badge>
                : <span className="text-xs text-muted-foreground">Replaced {r.replaced_at ? `${formatDateTimePT(r.replaced_at)} PT` : ""}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
