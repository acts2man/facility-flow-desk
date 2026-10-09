import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Upload, Trash2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import {
  DOCUMENT_TYPES, MAX_DOCUMENT_BYTES, stageLabel, documentTypeLabel, outcomeLabel, effectiveLlcId,
} from "@/lib/licensingItems";
import {
  updateItem, listDocuments, uploadDocument, getDocumentSignedUrl, softDeleteDocument,
} from "@/lib/licensingItemsData";
import { Field, ItemFields } from "@/components/licensing/ItemDialogs";
import { invalidateLicensingQueries } from "@/components/licensing/LogUpdateDialog";

const toForm = (c) => Object.fromEntries(Object.entries(c || {}).map(([k, v]) => [k, v ?? ""]));
const numOrNull = (v) => (v === "" || v === null || v === undefined ? null : Number(v));

// ── Overview: edit every field ──────────────────────────────────────────────

export function OverviewTab({ item, llcs, facilities, readOnly = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(toForm(item));
  useEffect(() => setF(toForm(item)), [item]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));

  const save = useMutation({
    mutationFn: () => updateItem(item.id, {
      ...f,
      llc_id: effectiveLlcId({ facilityId: f.facility_id, llcId: f.llc_id }, facilities) || "",
      review_every_days: Number(f.review_every_days) || 7,
      review_weekday: numOrNull(f.review_weekday),
    }),
    onSuccess: () => { invalidateLicensingQueries(qc, item.id); toast({ title: "Saved" }); },
    onError: (e) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardContent className="pt-5 space-y-4">
        <fieldset disabled={readOnly} className="space-y-3">
          <ItemFields f={f} set={set} setF={setF} llcs={llcs} facilities={facilities} idPrefix="pov" />
          <Field label="Notes" htmlFor="pov-notes"><Textarea id="pov-notes" rows={4} value={f.notes} onChange={set("notes")} /></Field>
          {item.resolved_on && (
            <>
              <p className="text-sm text-muted-foreground">Resolved {item.resolved_on} · {outcomeLabel(item.resolution_outcome)}</p>
              <Field label="Resolution note" htmlFor="pov-res"><Textarea id="pov-res" rows={3} value={f.resolution_text} onChange={set("resolution_text")} /></Field>
            </>
          )}
        </fieldset>
        {!readOnly && (
          <div className="flex justify-end">
            <Button disabled={!String(f.nickname).trim() || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Updates timeline ─────────────────────────────────────────────────────────

export function UpdatesTab({ updates, stageFilter, authorLabel }) {
  const shown = stageFilter === "all" ? updates : updates.filter((u) => u.stage_at_time === stageFilter);
  if (!shown.length) {
    return <p className="text-sm text-muted-foreground py-6 text-center">
      {updates.length ? "No updates were written under this stage." : "No updates yet."}
    </p>;
  }
  return (
    <ol className="space-y-3">
      {shown.map((u) => (
        <li key={u.id} className="rounded-md border p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-1">
            <span className="font-medium text-foreground">{u.update_date}</span>
            <Badge variant="secondary">{stageLabel(u.stage_at_time)}</Badge>
            <span>{authorLabel(u.author_id)}</span>
            {u.next_review_date && <span>· next review {u.next_review_date}</span>}
          </div>
          <p className="text-sm whitespace-pre-wrap">{u.note}</p>
        </li>
      ))}
    </ol>
  );
}

// ── Stage history (every move, forward and back) ─────────────────────────────

export function StageHistoryTab({ events, authorLabel }) {
  if (!events.length) return <p className="text-sm text-muted-foreground py-6 text-center">No stage history.</p>;
  return (
    <ol className="divide-y rounded-md border">
      {[...events].reverse().map((e) => (
        <li key={e.id} className="p-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium w-24">{e.reached_on}</span>
          <Badge variant="secondary">{stageLabel(e.stage)}</Badge>
          <span className="text-xs text-muted-foreground">recorded by {authorLabel(e.recorded_by)}</span>
        </li>
      ))}
    </ol>
  );
}

// ── Documents ─────────────────────────────────────────────────────────────────

export function DocumentsTab({ item, authorLabel, readOnly = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const inputRef = useRef(null);
  const [queue, setQueue] = useState([]); // [{file, document_type, title, document_date}]
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const { data: docs = [] } = useQuery({ queryKey: ["licensing-item", item.id, "documents"], queryFn: () => listDocuments(item.id) });

  const addFiles = (fileList) => {
    const files = Array.from(fileList || []);
    const tooBig = files.filter((f) => f.size > MAX_DOCUMENT_BYTES);
    if (tooBig.length) toast({ title: "Over 50 MB", description: tooBig.map((f) => f.name).join(", "), variant: "destructive" });
    setQueue((q) => [...q, ...files.filter((f) => f.size <= MAX_DOCUMENT_BYTES)
      .map((file) => ({ file, document_type: "", title: "", document_date: "" }))]);
  };
  const setEntry = (i, k, v) => setQueue((q) => q.map((it, j) => (j === i ? { ...it, [k]: v } : it)));

  const uploadAll = async () => {
    setBusy(true);
    const failed = [];
    for (const it of queue) {
      try {
        await uploadDocument({ itemId: item.id, file: it.file, documentType: it.document_type, title: it.title, documentDate: it.document_date });
      } catch (e) {
        failed.push({ ...it, error: e.message });
      }
    }
    setBusy(false);
    setQueue(failed);
    qc.invalidateQueries({ queryKey: ["licensing-item", item.id, "documents"] });
    if (failed.length) toast({ title: `${failed.length} file(s) did not upload`, description: failed[0].error, variant: "destructive" });
    else toast({ title: "Uploaded" });
  };

  const open = async (doc) => {
    // Open the tab synchronously (popup blockers), then point it at the ~60s signed URL.
    const win = window.open("", "_blank");
    try {
      const url = await getDocumentSignedUrl(doc);
      if (win) win.location.href = url; else window.location.assign(url);
    } catch (e) {
      if (win) win.close();
      toast({ title: "Could not open", description: e.message, variant: "destructive" });
    }
  };

  const del = useMutation({
    mutationFn: () => softDeleteDocument(deleting.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["licensing-item", item.id, "documents"] }); setDeleting(null); },
    onError: (e) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }),
  });

  const ready = queue.length > 0 && queue.every((it) => it.document_type);
  return (
    <div className="space-y-4">
      {!readOnly && (
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
          className={`rounded-md border-2 border-dashed p-6 text-center ${dragging ? "border-primary bg-primary/5" : "border-muted"}`}
        >
          <Upload className="w-6 h-6 mx-auto mb-2 text-muted-foreground" />
          <p className="text-sm">Drag files here, or</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => inputRef.current?.click()}>Choose files</Button>
          <input ref={inputRef} type="file" multiple className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <p className="text-xs text-muted-foreground mt-2">Applications, CCLD notices, plans of correction, correspondence, inspection reports, licenses. Up to 50 MB per file.</p>
        </div>
      )}

      {queue.length > 0 && (
        <Card><CardContent className="pt-4 space-y-3">
          {queue.map((it, i) => (
            <div key={`${it.file.name}-${i}`} className="grid grid-cols-1 sm:grid-cols-[1fr_12rem_10rem_auto] gap-2 items-center">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{it.file.name}</p>
                <Input className="mt-1" placeholder="Title (optional)" value={it.title} onChange={(e) => setEntry(i, "title", e.target.value)} />
                {it.error && <p className="text-xs text-red-600 mt-1">{it.error}</p>}
              </div>
              <Select value={it.document_type} onValueChange={(v) => setEntry(i, "document_type", v)}>
                <SelectTrigger aria-label="Document type"><SelectValue placeholder="Document type *" /></SelectTrigger>
                <SelectContent>{DOCUMENT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
              <Input type="date" aria-label="Document date" value={it.document_date} onChange={(e) => setEntry(i, "document_date", e.target.value)} />
              <Button variant="ghost" size="sm" onClick={() => setQueue((q) => q.filter((_, j) => j !== i))}>Remove</Button>
            </div>
          ))}
          <div className="flex justify-end">
            <Button disabled={!ready || busy} onClick={uploadAll}>{busy ? "Uploading…" : `Upload ${queue.length} file(s)`}</Button>
          </div>
        </CardContent></Card>
      )}

      {docs.length === 0 ? <p className="text-sm text-muted-foreground">No documents.</p> : (
        <ul className="divide-y rounded-md border">
          {docs.map((d) => (
            <li key={d.id} className="p-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <FileText className="w-4 h-4 text-muted-foreground" />
              <span className="flex-1 min-w-[10rem] text-sm">
                <span className="font-medium">{d.title || d.file_name}</span>
                <span className="block text-xs text-muted-foreground">
                  {documentTypeLabel(d.document_type)}{d.document_date ? ` · ${d.document_date}` : ""} · uploaded by {authorLabel(d.uploaded_by)}
                </span>
              </span>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => open(d)}><ExternalLink className="w-4 h-4" /> Open</Button>
              {!readOnly && <Button size="icon" variant="ghost" aria-label="Delete document" onClick={() => setDeleting(d)}><Trash2 className="w-4 h-4" /></Button>}
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this document?</AlertDialogTitle>
            <AlertDialogDescription>It is removed from the list. The file is kept and the deletion is recorded.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={() => del.mutate()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
