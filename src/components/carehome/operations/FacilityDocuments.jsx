/**
 * The one documents component. Every Operations tab mounts it inside a record's
 * expanded detail, scoped to that record:
 *
 *   <FacilityDocuments facilityId={id} entityType="lease" entityId={lease.id} />
 *
 * It lists that record's documents, uploads new ones, previews them inline
 * through a signed URL (the bucket is private) and deletes them object-first.
 *
 * `documentTypes` narrows the type dropdown; omit it and the component uses the
 * sensible per-tab list from DOCUMENT_TYPES_BY_ENTITY.
 *
 * Expiry is compared against todayLA() — the Pacific calendar date. A document
 * expiring inside 60 days is amber, one already past is red.
 */

import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import {
  WORKER_REQUIRED_MESSAGE, staffFullName, staffHref, workerOptions, workerRequiredForType,
} from "@/lib/staffAssociationDocs";
import {
  AlertTriangle, RefreshCw, ChevronDown, ChevronRight, Expand, FileText, Loader2, Paperclip,
  Trash2, Upload,
} from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import {
  DOCUMENT_TYPES_BY_ENTITY, EXPIRING_SOON_DAYS, documentExpiryStatus,
  documentTypeLabel, documentTypeOptions, documentsQueryKey, filesFromClipboard, formatFileSize, replacedByNewer,
  listFacilityDocuments, removeFacilityDocument, setDocumentStaff, uploadFacilityDocuments,
} from "@/lib/facilityDocumentsData";
import FacilityDocumentPreview from "@/components/carehome/operations/FacilityDocumentPreview";
import {
  ConfirmDialog, DateField, Field, SelectField, TextAreaField, TextField, ToneBadge,
  fmtDate, fmtDateTime,
} from "@/components/carehome/operations/opsUi";

import { usePersonLabel } from "@/hooks/usePersonLabel";
/** Amber inside 60 days, red once past. Returns null with no expiration date. */
export function ExpiryBadge({ expirationDate, today }) {
  const status = documentExpiryStatus(expirationDate, today);
  if (!status || status.status === "ok") return null;
  return status.status === "expired"
    ? <ToneBadge tone="red" icon={AlertTriangle}>Expired {fmtDate(expirationDate)}</ToneBadge>
    : <ToneBadge tone="amber">Expires in {status.days}d</ToneBadge>;
}

export default function FacilityDocuments({
  facilityId,
  entityType,
  entityId = null,
  documentTypes,
  title = "Documents",
  className = "",
  onlyTypes = null,
  readOnly = false,
  emptyText = "No documents attached to this record yet.",
  workerPicker = false,
  careHomeId = null,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [renewing, setRenewing] = useState(null);
  const [previewing, setPreviewing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [linking, setLinking] = useState(null);

  // workerPicker (Staff Association tab): each document names the worker it is about.
  const { data: allStaff = [] } = useQuery({
    queryKey: ["all-staff"],
    queryFn: () => base44.entities.Staff.list(),
    enabled: workerPicker,
  });
  const staffById = new Map(allStaff.map(s => [s.id, s]));
  const pickerOptions = workerPicker ? workerOptions(allStaff, { facilityId, careHomeId }) : [];

  const scoped = entityType === "general" || entityType === "tax" || entityType === "company_filing" || !!entityId;

  const queryKey = documentsQueryKey(facilityId, ["scoped", entityType, entityId || "none"]);
  const { data: allRows = [], isLoading, error } = useQuery({
    queryKey,
    queryFn: () => listFacilityDocuments(facilityId, { entityType, entityId }),
    enabled: !!facilityId && scoped,
  });

  // onlyTypes narrows a shared bucket of rows (e.g. the 'general' documents) to the types one tab owns.
  const rows = onlyTypes ? allRows.filter(r => onlyTypes.includes(r.document_type)) : allRows;

  const invalidate = () => qc.invalidateQueries({ queryKey: documentsQueryKey(facilityId) });

  const deleteMutation = useMutation({
    mutationFn: (doc) => removeFacilityDocument(doc),
    onSuccess: () => { invalidate(); setDeleting(null); toast({ title: "Document deleted" }); },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const linkMutation = useMutation({
    mutationFn: ({ doc, staffId }) => setDocumentStaff(doc.id, staffId),
    onSuccess: () => { invalidate(); qc.invalidateQueries({ queryKey: ["staff-linked-documents"] }); setLinking(null); toast({ title: "Worker linked" }); },
    onError: (err) => toast({ title: "Could not link the worker", description: err.message, variant: "destructive" }),
  });

  const expiringCount = rows.filter(r => {
    const s = documentExpiryStatus(r.expiration_date, today);
    return s && s.status !== "ok" && !replacedByNewer(r, rows);
  }).length;

  if (!scoped) {
    return (
      <div className={`border border-dashed border-border rounded-lg p-4 text-xs text-muted-foreground ${className}`}>
        Save this record before attaching documents to it.
      </div>
    );
  }

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {title} ({rows.length})
          </h4>
          {expiringCount > 0 && (
            <ToneBadge tone="amber">{expiringCount} expiring or expired</ToneBadge>
          )}
        </div>
        {!readOnly && (
          <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
            <Upload className="w-3.5 h-3.5 mr-1" /> Upload
          </Button>
        )}
      </div>

      {isLoading ? (
        <p className="text-xs text-muted-foreground py-2">Loading documents…</p>
      ) : error ? (
        <p className="text-xs text-destructive py-2 break-words">
          Could not load documents: {error.message}
        </p>
      ) : rows.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg py-6 px-4 text-center">
          <Paperclip className="w-6 h-6 text-muted-foreground/40 mx-auto mb-2" />
          <p className="text-xs text-muted-foreground">{emptyText}</p>
          {!readOnly && (
            <Button size="sm" className="mt-3" onClick={() => setUploadOpen(true)}>
              <Upload className="w-3.5 h-3.5 mr-1" /> Upload a document
            </Button>
          )}
        </div>
      ) : (
        <div className="border border-border rounded-lg divide-y divide-border bg-background">
          {rows.map(doc => (
            <DocumentRow
              key={doc.id}
              doc={doc}
              today={today}
              replacedBy={replacedByNewer(doc, rows)}
              onRenew={readOnly ? null : () => { setRenewing(doc); setUploadOpen(true); }}
              worker={workerPicker ? { staff: staffById.get(doc.staff_id) || null, linked: !!doc.staff_id } : null}
              onLinkWorker={workerPicker && !readOnly ? () => setLinking(doc) : null}
              onExpand={() => setPreviewing(doc)}
              onDelete={readOnly ? null : () => setDeleting(doc)}
            />
          ))}
        </div>
      )}

      <FacilityDocumentUploadDialog
        open={uploadOpen}
        onOpenChange={(v) => { setUploadOpen(v); if (!v) setRenewing(null); }}
        initial={renewing ? { document_type: renewing.document_type || "", title: renewing.title || "" } : null}
        heading={renewing ? `Upload the new ${documentTypeLabel(renewing.document_type)}` : undefined}
        facilityId={facilityId}
        entityType={entityType}
        entityId={entityId}
        documentTypes={documentTypes || DOCUMENT_TYPES_BY_ENTITY[entityType]}
        onUploaded={() => { invalidate(); qc.invalidateQueries({ queryKey: ["staff-linked-documents"] }); }}
        workerOptions={workerPicker ? pickerOptions : null}
      />

      <LinkWorkerDialog
        doc={linking}
        options={pickerOptions}
        busy={linkMutation.isPending}
        onClose={() => setLinking(null)}
        onSave={(staffId) => linkMutation.mutate({ doc: linking, staffId })}
      />

      <FacilityDocumentPreview doc={previewing} onClose={() => setPreviewing(null)} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Delete this document?"
        description={`${deleting?.file_name || "This file"} will be removed from storage and from this record. This cannot be undone.`}
        onConfirm={() => deleteMutation.mutate(deleting)}
        busy={deleteMutation.isPending}
      />
    </div>
  );
}

/** One compact row: name, type, dates, who uploaded it, expand and delete. */
function DocumentRow({ doc, today, onExpand, onDelete, worker = null, onLinkWorker = null, replacedBy = null, onRenew = null }) {
  const who = usePersonLabel();
  const expiry = documentExpiryStatus(doc.expiration_date, today);
  const needsRenewal = !!expiry && expiry.status !== "ok" && !replacedBy;
  const heading = doc.document_type ? documentTypeLabel(doc.document_type) : (doc.title || doc.file_name);
  const tone = replacedBy ? "" : expiry?.status === "expired"
    ? "bg-red-50 dark:bg-red-950/20"
    : expiry?.status === "expiring" ? "bg-amber-50 dark:bg-amber-950/20" : "";

  return (
    <div className={`flex items-start gap-3 px-3 py-2 ${tone}`}>
      <FileText className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />

      <div className="flex-1 min-w-0">
        <button
          type="button"
          onClick={onExpand}
          className="text-sm font-medium text-left hover:text-primary hover:underline break-all"
        >
          {heading}
        </button>
        <p className="text-xs text-muted-foreground break-all">{doc.file_name}</p>
        {worker && (
          <p className="text-xs mt-0.5">
            <span className="text-muted-foreground">Worker: </span>
            {worker.linked ? (
              staffHref(doc.staff_id) && worker.staff ? (
                <Link to={staffHref(doc.staff_id)} className="font-medium text-primary hover:underline">
                  {staffFullName(worker.staff)}
                </Link>
              ) : (
                <Link to={staffHref(doc.staff_id)} className="font-medium text-primary hover:underline">Open worker record</Link>
              )
            ) : (
              <>
                <span className="text-amber-700 font-medium">No worker linked</span>
                {onLinkWorker && (
                  <button type="button" onClick={onLinkWorker} className="ml-2 text-primary hover:underline">Link worker</button>
                )}
              </>
            )}
            {worker.linked && onLinkWorker && (
              <button type="button" onClick={onLinkWorker} className="ml-2 text-muted-foreground hover:underline">Change</button>
            )}
          </p>
        )}
        {doc.title && doc.document_type && <p className="text-xs text-muted-foreground break-words">{doc.title}</p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-muted-foreground">
          {doc.document_date && <span>Dated {fmtDate(doc.document_date)}</span>}
          {doc.expiration_date && <span>Expires {fmtDate(doc.expiration_date)}</span>}
          <span>{formatFileSize(doc.file_size_bytes)}</span>
          <span>
            {fmtDateTime(doc.uploaded_at)}
            {doc.uploaded_by_email ? ` · ${who(doc.uploaded_by_email)}` : ""}
          </span>
        </div>
        <div className="mt-1">
          {replacedBy
            ? <ToneBadge tone="grey">Replaced by a newer one (expires {fmtDate(replacedBy.expiration_date)})</ToneBadge>
            : <ExpiryBadge expirationDate={doc.expiration_date} today={today} />}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {needsRenewal && onRenew && (
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={onRenew}>
            <RefreshCw className="w-3 h-3 mr-1" /> Renew / upload new
          </Button>
        )}
        <Button variant="ghost" size="icon" className="h-7 w-7" title="Expand" onClick={onExpand}>
          <Expand className="w-3.5 h-3.5" />
        </Button>
        {onDelete && (
          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Delete" onClick={onDelete}>
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Collapsed-by-default wrapper, for the tabs whose records render as cards
 * (Insurance, Lease) rather than as rows that already expand. Nothing is
 * fetched until it is opened, so a home with twenty policies does not fire
 * twenty document queries on arrival.
 */
export function FacilityDocumentsDisclosure({
  label = "Documents", className = "", defaultOpen = false, ...props
}) {
  const [open, setOpen] = useState(defaultOpen);
  // A cross-tab link (Documents → source tab) can flip defaultOpen after mount.
  // It only ever opens — it never collapses something the user just opened.
  useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);
  return (
    <div className={`border-t border-border pt-2 ${className}`}>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 -ml-2 text-xs text-muted-foreground"
        onClick={() => setOpen(o => !o)}
      >
        {open ? <ChevronDown className="w-3.5 h-3.5 mr-1" /> : <ChevronRight className="w-3.5 h-3.5 mr-1" />}
        <Paperclip className="w-3.5 h-3.5 mr-1" /> {label}
      </Button>
      {open && <FacilityDocuments className="mt-2" {...props} />}
    </div>
  );
}

const BLANK_UPLOAD = {
  document_type: "", title: "", document_date: "", expiration_date: "", notes: "",
};

/**
 * The upload dialog, shared by <FacilityDocuments> and the Documents tab.
 *
 * One metadata set applies to every file picked in a single go — that is what
 * makes "drop the whole COI packet in at once" a two-click operation.
 */
export function FacilityDocumentUploadDialog({
  open, onOpenChange, facilityId, entityType, entityId = null, documentTypes,
  onUploaded, heading, workerOptions: workerChoices = null, initial = null,
}) {
  const { toast } = useToast();
  const [form, setForm] = useState(BLANK_UPLOAD);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [staffId, setStaffId] = useState("");

  useEffect(() => {
    if (open) { setForm({ ...BLANK_UPLOAD, ...(initial || {}) }); setFiles([]); setStaffId(""); }
  }, [open]);

  // Ctrl+V of a screenshot while this dialog is open adds it to the files.
  useEffect(() => {
    if (!open) return undefined;
    const onPaste = (e) => {
      const pasted = filesFromClipboard(e);
      if (!pasted.length) return;
      e.preventDefault();
      setFiles(prev => [...prev, ...pasted]);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open]);

  // With a worker list (Staff Association tab) the worker is required for staff association / LIC 500 documents.
  const showWorker = !!workerChoices;
  const workerMissing = showWorker && workerRequiredForType(form.document_type) && !staffId;

  const set = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  const typeOptions = documentTypeOptions(
    documentTypes || DOCUMENT_TYPES_BY_ENTITY[entityType] || DOCUMENT_TYPES_BY_ENTITY.general,
  );

  const submit = async () => {
    if (!files.length) return;
    if (workerMissing) { toast({ title: WORKER_REQUIRED_MESSAGE, variant: "destructive" }); return; }
    setBusy(true);
    try {
      const rows = await uploadFacilityDocuments({
        facilityId,
        entityType,
        entityId,
        files,
        documentType: form.document_type,
        title: form.title,
        documentDate: form.document_date,
        expirationDate: form.expiration_date,
        notes: form.notes,
        staffId: showWorker ? staffId || null : null,
      });
      toast({ title: rows.length === 1 ? "Document uploaded" : `${rows.length} documents uploaded` });
      onUploaded?.(rows);
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{heading || "Upload documents"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <Field
            label="Files"
            hint="Pick one or more, or press Ctrl+V to paste a screenshot. Everything below is applied to every file in this upload."
          >
            <Input
              type="file"
              multiple
              disabled={busy}
              onChange={(e) => setFiles(Array.from(e.target.files || []))}
            />
          </Field>

          {files.length > 0 && (
            <ul className="text-xs text-muted-foreground border border-border rounded-md divide-y divide-border">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="px-3 py-1.5 flex justify-between gap-3">
                  <span className="truncate">{f.name}</span>
                  <span className="shrink-0">{formatFileSize(f.size)}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="Document type"
              value={form.document_type}
              onChange={set("document_type")}
              options={typeOptions}
              allowEmpty
              placeholder="Uncategorised"
            />
            {showWorker && (
              <SelectField
                label="Worker this document is about"
                className="sm:col-span-2"
                value={staffId}
                onChange={setStaffId}
                options={workerChoices.map(o => ({ value: o.value, label: o.group === "home" ? o.label : `${o.label} (other home)` }))}
                allowEmpty
                placeholder="Choose a worker…"
                hint={workerMissing ? "Required for staff association and LIC 500 documents." : "People at this home are listed first."}
              />
            )}
            <TextField
              label="Title (optional)"
              value={form.title}
              onChange={set("title")}
              placeholder="What this document is"
            />
            <DateField label="Document date" value={form.document_date} onChange={set("document_date")} />
            <DateField
              label="Expiration date"
              value={form.expiration_date}
              onChange={set("expiration_date")}
              hint={`Flagged amber inside ${EXPIRING_SOON_DAYS} days, red once past.`}
            />
            <TextAreaField label="Notes" className="sm:col-span-2" rows={2}
                           value={form.notes} onChange={set("notes")} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={busy || !files.length || workerMissing}>
            {busy && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />}
            {busy ? "Uploading…" : files.length > 1 ? `Upload ${files.length} files` : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Pick (or change) the worker an existing document is about. */
function LinkWorkerDialog({ doc, options, busy, onClose, onSave }) {
  const [staffId, setStaffId] = useState("");
  useEffect(() => { setStaffId(doc?.staff_id || ""); }, [doc]);
  return (
    <Dialog open={!!doc} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Link this document to a worker</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground break-all">{doc?.file_name}</p>
        <SelectField label="Worker" value={staffId} onChange={setStaffId} options={options.map(o => ({ value: o.value, label: o.group === "home" ? o.label : `${o.label} (other home)` }))} placeholder="Choose a worker…" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => onSave(staffId)} disabled={busy || !staffId}>
            {busy && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
