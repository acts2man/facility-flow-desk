import React, { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, FilePlus, FileText, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { canViewPermitsProjects } from "@/lib/permissions";
import { formatDateTimePT } from "@/lib/timezone";
import { makeLicensingAuthorLabel } from "@/lib/licensingItems";
import { listAuthorDirectory } from "@/lib/licensingItemsData";
import {
  listCertificateFiles, uploadCertificateObject, recordCertificateFile, recordCertificateDocument, removeCertificateFile,
  openCertificateFile,
} from "@/lib/adminCertificatesData";
import {
  CERT_FILE_ACCEPT, CERT_FILE_HELP, validateCertFile, currentCertFile, formatFileSize, groupCertDocs, certDocKind, certDocKindLabel,
  ADD_DOCUMENT_KINDS, CERT_NOTE_MAX, REMOVE_REASON_MAX, validateCertNote, validateRemoveReason, explainRemoveError,
} from "@/lib/adminCertFiles";
import { ADMIN_CERT_KEY, useInvalidateAdminCert } from "@/hooks/useAdminCertData";

/**
 * The certificate's documents: the certificate file (one current; upload, replace), other documents (state approval
 * email, exam results, mailing receipt, other; as many as needed), open, and the history grouped by kind.
 *
 * The bytes sit in a private bucket and open only through a 60-second signed link. Replacing adds a new file and marks
 * the old one replaced. Who uploaded and when are stamped by the database.
 *
 * REMOVE is shown only to executive_director / app_manager (canViewPermitsProjects, the client twin of the database's
 * is_exec_projects_access()). The database is what enforces it: anyone else is refused. A removed document is hidden
 * from the history and the staff page; the stored file is kept. Executives see a collapsed, read-only "Removed (n)" list.
 *
 * If a file reaches storage but its record does not save, the message says what is left in storage and offers
 * "Try saving the record again", which repeats only the record step (the file is not uploaded twice).
 */
export default function CertificateFiles({ person, certificate }) {
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  const canRemove = canViewPermitsProjects(functionalRole);
  const invalidate = useInvalidateAdminCert();
  const inputRef = useRef(null);
  const docInputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // { text, pending? }
  const [adding, setAdding] = useState(false);
  const [docKind, setDocKind] = useState(ADD_DOCUMENT_KINDS[0].value);
  const [docNote, setDocNote] = useState("");
  const [removing, setRemoving] = useState(null); // { id, reason, error }
  const [showRemoved, setShowRemoved] = useState(false);

  const { data: rows = [], isLoading, error: loadError } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "files", certificate.id],
    queryFn: () => listCertificateFiles(certificate.id),
    retry: false,
  });
  const ids = [...new Set(rows.flatMap((r) => [r.uploaded_by, r.removed_by]).filter(Boolean))].sort();
  const { data: dir } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "authors", ids.join(",")],
    queryFn: () => listAuthorDirectory(ids),
    enabled: ids.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const authorLabel = makeLicensingAuthorLabel(dir?.userById || {}, dir?.roleRows || []);

  const current = currentCertFile(rows);
  const { groups, removed } = groupCertDocs(rows);

  const saveRecord = async (pending) => {
    setBusy(true);
    try {
      const isDoc = pending.kind && pending.kind !== "certificate";
      if (isDoc) await recordCertificateDocument(pending); else await recordCertificateFile(pending);
      setProblem(null);
      if (isDoc) { setAdding(false); setDocNote(""); }
      toast({ title: isDoc ? "Document added" : pending.replacedPrevious ? "Certificate file replaced" : "Certificate file uploaded" });
    } catch (e) {
      setProblem({ text: e.message, pending });
    } finally {
      setBusy(false);
      invalidate();
    }
  };

  const handleFile = async (file, doc = null) => {
    if (!file) return;
    const invalid = validateCertFile(file) || (doc ? validateCertNote(doc.note) : null);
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
    if (doc) Object.assign(pending, { kind: doc.kind, note: doc.note });
    await saveRecord(pending);
  };

  const open = async (row) => {
    try {
      await openCertificateFile(row);
    } catch (e) {
      toast({ title: "Could not open the file", description: e.message, variant: "destructive" });
    }
  };

  const confirmRemove = async () => {
    const reasonProblem = validateRemoveReason(removing.reason);
    if (reasonProblem) { setRemoving({ ...removing, error: reasonProblem }); return; }
    setBusy(true);
    try {
      await removeCertificateFile(removing.id, removing.reason);
      setRemoving(null);
      toast({ title: "Document removed", description: "It no longer shows in the list. The stored file is kept." });
    } catch (e) {
      setRemoving({ ...removing, error: explainRemoveError(e) });
    } finally {
      setBusy(false);
      invalidate();
    }
  };

  const noteLeft = CERT_NOTE_MAX - docNote.trim().length;
  const blocked = busy || isLoading || !!problem?.pending;

  return (
    <section className="rounded-md border p-3 space-y-2" data-testid="certificate-files" aria-label="Certificate file">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm min-w-0">
          <span className="font-medium">Certificate file</span>
          {!isLoading && !loadError && (
            <span className="text-muted-foreground break-all"> · {current ? current.file_name : "No file uploaded yet"}</span>
          )}
        </div>
        {!loadError && (
          <div className="flex flex-wrap gap-2">
            {current && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => open(current)}>
                <ExternalLink className="w-3.5 h-3.5" /> View certificate
              </Button>
            )}
            <Button size="sm" variant="outline" className="gap-1.5" disabled={blocked} onClick={() => inputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" /> {busy && !adding ? "Uploading…" : current ? "Replace file" : "Upload file"}
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={blocked} aria-expanded={adding}
              onClick={() => { setAdding((a) => !a); setProblem(null); }}>
              <FilePlus className="w-3.5 h-3.5" /> Add document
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
          {CERT_FILE_HELP} Replacing keeps the earlier file in the history below. Other papers, like the state&apos;s approval
          email, go in with Add document.{" "}
          {person?.staff_id
            ? "The current certificate file also shows as a View certificate link on this person's staff page."
            : "This person has no staff record, so the files show on this tab only."}
        </p>
      )}

      {adding && !loadError && (
        <div className="rounded-md border bg-muted/30 p-3 space-y-2" data-testid="add-document-panel">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_1fr]">
            <label className="text-sm space-y-1">
              <span className="block text-xs text-muted-foreground">Kind of document</span>
              <select
                className="w-full h-9 rounded-md border bg-background px-2 text-sm"
                value={docKind}
                onChange={(e) => setDocKind(e.target.value)}
                data-testid="add-document-kind"
              >
                {ADD_DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </label>
            <label className="text-sm space-y-1">
              <span className="block text-xs text-muted-foreground">Note (optional)</span>
              <input
                type="text"
                className="w-full h-9 rounded-md border bg-background px-2 text-sm"
                maxLength={CERT_NOTE_MAX}
                value={docNote}
                onChange={(e) => setDocNote(e.target.value)}
                placeholder="For example: approval email dated Dec 2"
                data-testid="add-document-note"
              />
              <span className="block text-xs text-muted-foreground">{noteLeft} characters left</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="gap-1.5" disabled={busy} onClick={() => docInputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" /> {busy ? "Uploading…" : "Choose file and add"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setAdding(false); setDocNote(""); }}>Cancel</Button>
            <input
              ref={docInputRef}
              type="file"
              className="hidden"
              accept={CERT_FILE_ACCEPT}
              aria-label="Choose a document file"
              data-testid="add-document-input"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; handleFile(f, { kind: docKind, note: docNote }); }}
            />
          </div>
          <p className="text-xs text-muted-foreground">{CERT_FILE_HELP} A document can be added more than once.</p>
        </div>
      )}

      {problem && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800 space-y-2" data-testid="certificate-file-problem">
          <p className="break-words">{problem.text}</p>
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
        <div className="space-y-3" data-testid="certificate-file-history" aria-label="File history">
          {groups.map((g) => (
            <div key={g.kind} data-testid={`doc-group-${g.kind}`}>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label} ({g.rows.length})</h4>
              <ul className="divide-y text-sm">
                {g.rows.map((r) => (
                  <li key={r.id} className="py-1.5 space-y-1" data-testid="doc-row">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <button type="button" className="inline-flex items-center gap-1.5 text-primary hover:underline text-left break-all" onClick={() => open(r)}>
                        <FileText className="w-3.5 h-3.5 shrink-0" /> {r.file_name}
                      </button>
                      <span className="text-xs text-muted-foreground">{formatFileSize(r.size_bytes)}</span>
                      <span className="text-xs text-muted-foreground">
                        Uploaded {formatDateTimePT(r.uploaded_at)} PT by {authorLabel(r.uploaded_by)}
                      </span>
                      {certDocKind(r) === "certificate" && (r.is_current
                        ? <Badge variant="outline" className="bg-emerald-50 text-emerald-800 border-emerald-200">Current</Badge>
                        : <span className="text-xs text-muted-foreground">Replaced {r.replaced_at ? `${formatDateTimePT(r.replaced_at)} PT` : ""}</span>)}
                      {canRemove && removing?.id !== r.id && (
                        <Button size="sm" variant="ghost" className="h-7 gap-1 text-red-700 hover:text-red-800 ml-auto" disabled={busy}
                          onClick={() => setRemoving({ id: r.id, reason: "", error: null })} data-testid="doc-remove">
                          <Trash2 className="w-3.5 h-3.5" /> Remove
                        </Button>
                      )}
                    </div>
                    {r.note && <p className="text-xs text-muted-foreground break-words">Note: {r.note}</p>}
                    {canRemove && removing?.id === r.id && (
                      <div className="rounded-md border border-red-200 bg-red-50 p-2 space-y-2" data-testid="doc-remove-panel">
                        <p className="text-xs text-red-900">
                          Remove &quot;{r.file_name}&quot;? It will stop showing here and on the staff page. The stored file is kept and
                          executives can still see that it was removed. This cannot be undone from the screen.
                        </p>
                        <label className="block text-xs text-red-900">
                          Why is it being removed? ({REMOVE_REASON_MAX} characters at most)
                          <textarea
                            className="mt-1 w-full rounded-md border bg-background p-2 text-sm text-foreground"
                            rows={2}
                            maxLength={REMOVE_REASON_MAX}
                            value={removing.reason}
                            onChange={(e) => setRemoving({ ...removing, reason: e.target.value, error: null })}
                            data-testid="doc-remove-reason"
                          />
                        </label>
                        {removing.error && <p role="alert" className="text-xs text-red-800" data-testid="doc-remove-error">{removing.error}</p>}
                        <div className="flex gap-2">
                          <Button size="sm" variant="destructive" disabled={busy} onClick={confirmRemove}>{busy ? "Removing…" : "Remove document"}</Button>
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

      {canRemove && removed.length > 0 && (
        <div className="pt-1" data-testid="removed-docs">
          <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            aria-expanded={showRemoved} onClick={() => setShowRemoved((v) => !v)} data-testid="removed-docs-toggle">
            {showRemoved ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />} Removed ({removed.length})
          </button>
          {showRemoved && (
            <ul className="mt-1 divide-y text-xs text-muted-foreground" data-testid="removed-docs-list">
              {removed.map((r) => (
                <li key={r.id} className="py-1.5 space-y-0.5">
                  <div className="break-all"><span className="text-foreground">{r.file_name}</span> · {certDocKindLabel(certDocKind(r))}</div>
                  <div>Removed {formatDateTimePT(r.removed_at)} PT by {authorLabel(r.removed_by)}</div>
                  <div className="break-words">Why: {r.removed_reason}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
