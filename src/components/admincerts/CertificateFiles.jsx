import React, { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileText, Plus, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { canViewPermitsProjects } from "@/lib/permissions";
import { formatDateTimePT } from "@/lib/timezone";
import { makeLicensingAuthorLabel } from "@/lib/licensingItems";
import { listAuthorDirectory } from "@/lib/licensingItemsData";
import {
  listCertificateFiles, uploadCertificateObject, recordCertificateFile, openCertificateFile, removeCertificateFile,
} from "@/lib/adminCertificatesData";
import {
  CERT_FILE_ACCEPT, CERT_FILE_HELP, validateCertFile, currentCertFile, groupCertFiles, removedCertFiles, formatFileSize,
  CERT_DOC_KINDS, CERT_NOTE_MAX, certDocKindLabel, validateDocNote, validateRemovalReason, REMOVAL_REASON_MAX,
} from "@/lib/adminCertFiles";
import { ADMIN_CERT_KEY, useInvalidateAdminCert } from "@/hooks/useAdminCertData";

/**
 * The certificate's documents: the certificate file (upload / replace), any number of other documents (approval email,
 * exam results, mailing receipt, other) added with "Add document", open, and the history grouped by kind.
 *
 * The bytes sit in a private bucket and open only through a 60-second signed link. Nothing is ever deleted: replacing
 * adds a new file and marks the old one replaced; an executive can REMOVE a wrongly uploaded document, which hides it
 * (the record and the stored file are kept). Remove and the Removed list show only for executives (the same seats as
 * Permits & Projects) and the database enforces it. Who uploaded and when are stamped by the database.
 *
 * If the file reaches storage but its record does not save, the message says what is left in storage and offers
 * "Try saving the record again", which repeats only the record step (the file is not uploaded twice).
 */
export default function CertificateFiles({ person, certificate }) {
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  const isExec = canViewPermitsProjects(functionalRole);
  const invalidate = useInvalidateAdminCert();
  const inputRef = useRef(null);
  const docInputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // { text, pending? }
  const [adding, setAdding] = useState(false);
  const [docKind, setDocKind] = useState("approval_email");
  const [docNote, setDocNote] = useState("");
  const [removing, setRemoving] = useState(null); // { id, reason, error }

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
  const groups = groupCertFiles(rows);
  const removed = isExec ? removedCertFiles(rows) : [];
  const removerIds = [...new Set(removed.map((r) => r.removed_by).filter(Boolean))].sort();
  const { data: removerDir } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "authors", "removers", removerIds.join(",")],
    queryFn: () => listAuthorDirectory(removerIds),
    enabled: removerIds.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const removerLabel = makeLicensingAuthorLabel(removerDir?.userById || {}, removerDir?.roleRows || []);

  const saveRecord = async (pending) => {
    setBusy(true);
    try {
      await recordCertificateFile(pending);
      setProblem(null);
      toast({ title: pending.kind && pending.kind !== "certificate" ? "Document added" : pending.replacedPrevious ? "Certificate file replaced" : "Certificate file uploaded" });
    } catch (e) {
      setProblem({ text: e.message, pending });
    } finally {
      setBusy(false);
      invalidate();
    }
  };

  const handleFile = async (file, extra = {}) => {
    if (!file) return;
    const invalid = validateCertFile(file) || validateDocNote(extra.note);
    if (invalid) { setProblem({ text: invalid }); return; }
    setProblem(null);
    setBusy(true);
    let pending;
    try {
      pending = await uploadCertificateObject(certificate.id, file, extra);
    } catch (e) {
      setBusy(false);
      setProblem({ text: e.message });
      return;
    }
    await saveRecord(pending);
  };

  const handleAddDocument = async (file) => {
    await handleFile(file, { kind: docKind, note: docNote });
    setAdding(false);
    setDocNote("");
  };

  const confirmRemove = async () => {
    const invalid = validateRemovalReason(removing.reason);
    if (invalid) { setRemoving({ ...removing, error: invalid }); return; }
    setBusy(true);
    try {
      await removeCertificateFile(removing.id, removing.reason);
      setRemoving(null);
      toast({ title: "Document removed", description: "It is hidden from the list. The stored file is kept." });
    } catch (e) {
      setRemoving({ ...removing, error: e.message });
    } finally {
      setBusy(false);
      invalidate();
    }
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
          <div className="flex flex-wrap gap-2">
            {current && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => open(current)}>
                <ExternalLink className="w-3.5 h-3.5" /> View certificate
              </Button>
            )}
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy || isLoading || !!problem?.pending} onClick={() => inputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" /> {busy ? "Uploading…" : current ? "Replace file" : "Upload file"}
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy || isLoading || !!problem?.pending} onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
              <Plus className="w-3.5 h-3.5" /> Add document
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

      {adding && !loadError && (
        <div className="rounded-md border bg-muted/30 p-2 space-y-2" data-testid="add-document-panel">
          <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
            <label className="text-xs space-y-1">
              <span className="font-medium">What is it?</span>
              <select
                className="block w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={docKind}
                onChange={(e) => setDocKind(e.target.value)}
                aria-label="Document kind"
                data-testid="add-document-kind"
              >
                {CERT_DOC_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
            <label className="text-xs space-y-1">
              <span className="font-medium">Note (optional)</span>
              <input
                className="block w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={docNote}
                maxLength={CERT_NOTE_MAX}
                onChange={(e) => setDocNote(e.target.value)}
                aria-label="Document note"
                data-testid="add-document-note"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="gap-1.5" disabled={busy} onClick={() => docInputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" /> {busy ? "Uploading…" : "Choose file and add"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
            <span className="text-xs text-muted-foreground">{CERT_FILE_HELP}</span>
          </div>
          <input
            ref={docInputRef}
            type="file"
            className="hidden"
            accept={CERT_FILE_ACCEPT}
            aria-label="Choose a document"
            data-testid="document-file-input"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; handleAddDocument(f); }}
          />
        </div>
      )}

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

      {groups.length > 0 && (
        <div className="space-y-2" data-testid="certificate-file-history" aria-label="File history">
          {groups.map((g) => (
            <div key={g.value} data-testid={`file-group-${g.value}`}>
              <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</h5>
              <ul className="divide-y text-sm">
                {g.rows.map((r) => (
                  <li key={r.id} className="py-1.5 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
                      {isExec && (
                        <Button size="sm" variant="ghost" className="h-7 gap-1 text-red-700" disabled={busy} onClick={() => setRemoving({ id: r.id, reason: "", error: null })} aria-label={`Remove ${r.file_name}`}>
                          <Trash2 className="w-3.5 h-3.5" /> Remove
                        </Button>
                      )}
                    </div>
                    {r.note && <p className="text-xs text-muted-foreground" data-testid="file-note">{r.note}</p>}
                    {isExec && removing?.id === r.id && (
                      <div className="rounded-md border border-red-200 bg-red-50 p-2 space-y-2" data-testid="remove-panel">
                        <p className="text-xs text-red-900">
                          This hides the document from the list. The record and the stored file are kept. Say why it is being removed.
                        </p>
                        <textarea
                          className="block w-full rounded-md border border-input bg-background p-2 text-sm"
                          rows={2}
                          maxLength={REMOVAL_REASON_MAX}
                          value={removing.reason}
                          onChange={(e) => setRemoving({ ...removing, reason: e.target.value, error: null })}
                          aria-label="Why is this document being removed?"
                          data-testid="remove-reason"
                        />
                        {removing.error && <p role="alert" className="text-xs text-red-800">{removing.error}</p>}
                        <div className="flex gap-2">
                          <Button size="sm" variant="destructive" disabled={busy} onClick={confirmRemove}>Remove document</Button>
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {isExec && removed.length > 0 && (
        <details className="text-sm" data-testid="removed-documents">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Removed ({removed.length})</summary>
          <ul className="mt-1 divide-y">
            {removed.map((r) => (
              <li key={r.id} className="py-1.5 text-xs space-y-0.5">
                <div>
                  <span className="font-medium">{r.file_name}</span>
                  <span className="text-muted-foreground"> · {certDocKindLabel(r.kind || "certificate")}</span>
                </div>
                <div className="text-muted-foreground">
                  Removed {formatDateTimePT(r.removed_at)} PT by {removerLabel(r.removed_by)}: {r.removed_reason}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
