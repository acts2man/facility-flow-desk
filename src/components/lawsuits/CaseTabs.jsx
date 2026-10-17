import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Upload, Trash2, ExternalLink, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { llcShortName } from "@/lib/llcLabel";
import {
  DISCOVERY_TURNS, WEEKDAYS, PAYMENT_TYPES, DOCUMENT_TYPES, MAX_DOCUMENT_BYTES,
  stageLabel, paymentTypeLabel, documentTypeLabel, resolutionTypeLabel,
  totalPaid, settlementSummary, formatMoney,
} from "@/lib/legalCases";
import {
  updateCase, listPayments, addPayment, updatePayment, removePayment,
  listDocuments, uploadDocument, getDocumentSignedUrl, softDeleteDocument,
} from "@/lib/legalCasesData";
import { Field, LlcSelect } from "@/components/lawsuits/CaseDialogs";
import { invalidateLawsuitQueries } from "@/components/lawsuits/LogUpdateDialog";

const NONE = "__none__";
const toForm = (c) => Object.fromEntries(Object.entries(c || {}).map(([k, v]) => [k, v ?? ""]));
const numOrNull = (v) => (v === "" || v === null || v === undefined ? null : Number(v));

// ── Overview: edit every field ──────────────────────────────────────────────

export function OverviewTab({ legalCase, llcs }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(toForm(legalCase));
  useEffect(() => setF(toForm(legalCase)), [legalCase]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));

  const save = useMutation({
    mutationFn: () => updateCase(legalCase.id, {
      ...f,
      individuals_removed: Boolean(f.individuals_removed),
      amount_claimed: numOrNull(f.amount_claimed),
      review_every_days: Number(f.review_every_days) || 7,
      review_weekday: numOrNull(f.review_weekday),
      settlement_total: numOrNull(f.settlement_total),
      settlement_lump_sum: numOrNull(f.settlement_lump_sum),
      settlement_installment_amount: numOrNull(f.settlement_installment_amount),
      settlement_installment_count: numOrNull(f.settlement_installment_count),
    }),
    onSuccess: () => { invalidateLawsuitQueries(qc, legalCase.id); toast({ title: "Saved" }); },
    onError: (e) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardContent className="pt-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Nickname" htmlFor="ov-nick"><Input id="ov-nick" value={f.nickname} onChange={set("nickname")} /></Field>
          <Field label="Legal name (caption)" htmlFor="ov-legal"><Input id="ov-legal" value={f.legal_name} onChange={set("legal_name")} /></Field>
          <Field label="Case number" htmlFor="ov-num"><Input id="ov-num" value={f.case_number} onChange={set("case_number")} /></Field>
          <Field label="Court" htmlFor="ov-court"><Input id="ov-court" value={f.court} onChange={set("court")} /></Field>
          <Field label="Judge" htmlFor="ov-judge"><Input id="ov-judge" value={f.judge ?? ""} onChange={set("judge")} /></Field>
          <Field label="Department" htmlFor="ov-dept"><Input id="ov-dept" value={f.department ?? ""} onChange={set("department")} /></Field>
          <Field label="Also known as" htmlFor="ov-aka"><Input id="ov-aka" value={f.also_known_as ?? ""} onChange={set("also_known_as")} /></Field>
          <Field label="Court case link" htmlFor="ov-url"><Input id="ov-url" type="url" placeholder="https://" value={f.court_url ?? ""} onChange={set("court_url")} /></Field>
          <Field label="LLC" htmlFor="ov-llc"><LlcSelect id="ov-llc" llcs={llcs} value={f.llc_id} onChange={set("llc_id")} /></Field>
          <Field label="Served on" htmlFor="ov-served"><Input id="ov-served" type="date" value={f.served_on} onChange={set("served_on")} /></Field>
          <Field label="Status (one line)" htmlFor="ov-status" className="sm:col-span-2">
            <Input id="ov-status" maxLength={200} value={f.status_summary} onChange={set("status_summary")} />
          </Field>
          <Field label="Discovery — whose turn" htmlFor="ov-turn">
            <Select value={f.discovery_turn || "unknown"} onValueChange={set("discovery_turn")}>
              <SelectTrigger id="ov-turn"><SelectValue /></SelectTrigger>
              <SelectContent>{DISCOVERY_TURNS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Amount claimed" htmlFor="ov-claim"><Input id="ov-claim" type="number" min="0" step="0.01" value={f.amount_claimed} onChange={set("amount_claimed")} /></Field>
          <Field label="Individuals named" htmlFor="ov-ind" className="sm:col-span-2">
            <Textarea id="ov-ind" rows={2} value={f.individuals_named} onChange={set("individuals_named")} />
          </Field>
          <div className="flex items-center gap-2">
            <Checkbox id="ov-removed" checked={Boolean(f.individuals_removed) && f.individuals_removed !== ""}
              onCheckedChange={(v) => setF((p) => ({ ...p, individuals_removed: Boolean(v) }))} />
            <label htmlFor="ov-removed" className="text-sm">Individuals removed from the case</label>
          </div>
          <Field label="Removed on" htmlFor="ov-removed-on"><Input id="ov-removed-on" type="date" value={f.individuals_removed_on} onChange={set("individuals_removed_on")} /></Field>
          <Field label="Attorney" htmlFor="ov-att"><Input id="ov-att" value={f.attorney_name} onChange={set("attorney_name")} /></Field>
          <Field label="Attorney firm" htmlFor="ov-firm"><Input id="ov-firm" value={f.attorney_firm} onChange={set("attorney_firm")} /></Field>
          <Field label="Review every (days)" htmlFor="ov-every"><Input id="ov-every" type="number" min="1" max="365" value={f.review_every_days} onChange={set("review_every_days")} /></Field>
          <Field label="Review day" htmlFor="ov-wd">
            <Select value={f.review_weekday === "" ? NONE : String(f.review_weekday)}
              onValueChange={(v) => setF((p) => ({ ...p, review_weekday: v === NONE ? "" : Number(v) }))}>
              <SelectTrigger id="ov-wd"><SelectValue /></SelectTrigger>
              <SelectContent>
                {WEEKDAYS.map((w) => <SelectItem key={w.value} value={String(w.value)}>{w.label}</SelectItem>)}
                <SelectItem value={NONE}>Any day</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Settlement total" htmlFor="ov-st"><Input id="ov-st" type="number" min="0" step="0.01" value={f.settlement_total} onChange={set("settlement_total")} /></Field>
          <Field label="Settlement lump sum" htmlFor="ov-sl"><Input id="ov-sl" type="number" min="0" step="0.01" value={f.settlement_lump_sum} onChange={set("settlement_lump_sum")} /></Field>
          <Field label="Installment amount" htmlFor="ov-sia"><Input id="ov-sia" type="number" min="0" step="0.01" value={f.settlement_installment_amount} onChange={set("settlement_installment_amount")} /></Field>
          <Field label="Number of installments" htmlFor="ov-sic"><Input id="ov-sic" type="number" min="0" step="1" value={f.settlement_installment_count} onChange={set("settlement_installment_count")} /></Field>
          <Field label="Notes" htmlFor="ov-notes" className="sm:col-span-2"><Textarea id="ov-notes" rows={4} value={f.notes} onChange={set("notes")} /></Field>
          {legalCase.stage === "resolved" && (
            <>
              <div className="sm:col-span-2 text-sm text-muted-foreground">
                Resolved {legalCase.resolved_on} · {resolutionTypeLabel(legalCase.resolution_type)} · paid {formatMoney(legalCase.resolution_amount_paid)}
              </div>
              <Field label="Resolution" htmlFor="ov-res" className="sm:col-span-2"><Textarea id="ov-res" rows={3} value={f.resolution_text} onChange={set("resolution_text")} /></Field>
            </>
          )}
        </div>
        <div className="flex justify-end">
          <Button disabled={!String(f.nickname).trim() || !String(f.legal_name).trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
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

// ── Money ─────────────────────────────────────────────────────────────────────

const EMPTY_PAYMENT = { paid_on: "", payee: "", payment_type: "attorney_fee", amount: "", paid_by_llc_id: "", memo: "" };

function PaymentDialog({ open, onOpenChange, legalCase, payment, llcs }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState(EMPTY_PAYMENT);
  useEffect(() => {
    if (open) setF(payment ? toForm(payment) : { ...EMPTY_PAYMENT, paid_on: todayLA(), paid_by_llc_id: legalCase.llc_id || "" });
  }, [open, payment, legalCase.llc_id]);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? e.target.value : e }));
  const save = useMutation({
    mutationFn: () => {
      const row = { ...f, amount: Number(f.amount) };
      return payment ? updatePayment(payment.id, row) : addPayment(legalCase.id, row);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lawsuit", legalCase.id] });
      qc.invalidateQueries({ queryKey: ["lawsuits"] });
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Could not save the payment", description: e.message, variant: "destructive" }),
  });
  const valid = f.paid_on && String(f.payee).trim() && Number(f.amount) > 0 && f.payment_type;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg w-[calc(100vw-2rem)] max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{payment ? "Edit payment" : "Add payment"}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Paid on *" htmlFor="pm-on"><Input id="pm-on" type="date" value={f.paid_on} onChange={set("paid_on")} /></Field>
          <Field label="Amount *" htmlFor="pm-amt"><Input id="pm-amt" type="number" min="0.01" step="0.01" value={f.amount} onChange={set("amount")} /></Field>
          <Field label="Payee *" htmlFor="pm-payee" className="sm:col-span-2"><Input id="pm-payee" value={f.payee} onChange={set("payee")} /></Field>
          <Field label="Type *" htmlFor="pm-type">
            <Select value={f.payment_type} onValueChange={set("payment_type")}>
              <SelectTrigger id="pm-type"><SelectValue /></SelectTrigger>
              <SelectContent>{PAYMENT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Paid by (LLC)" htmlFor="pm-llc"><LlcSelect id="pm-llc" llcs={llcs} value={f.paid_by_llc_id} onChange={set("paid_by_llc_id")} /></Field>
          <Field label="Memo" htmlFor="pm-memo" className="sm:col-span-2"><Input id="pm-memo" value={f.memo} onChange={set("memo")} /></Field>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}

export function MoneyTab({ legalCase, llcs }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: payments = [] } = useQuery({ queryKey: ["lawsuit", legalCase.id, "payments"], queryFn: () => listPayments(legalCase.id) });
  const [editing, setEditing] = useState(null); // null | "new" | row
  const [removing, setRemoving] = useState(null);
  const llcByCode = useMemo(() => Object.fromEntries((llcs || []).map((l) => [l.llc_id, l])), [llcs]);
  const settlement = settlementSummary(legalCase, payments);
  const remove = useMutation({
    mutationFn: () => removePayment(removing.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["lawsuit", legalCase.id] }); qc.invalidateQueries({ queryKey: ["lawsuits"] }); setRemoving(null); },
    onError: (e) => toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Stat label="Total paid" value={formatMoney(totalPaid(payments))} />
        {settlement && (
          <>
            <Stat label="Settlement total" value={formatMoney(settlement.total)} />
            <Stat label="Settlement paid so far" value={formatMoney(settlement.paidSoFar)} />
            <Stat label="Remaining" value={formatMoney(settlement.remaining)} />
            {settlement.installmentsLeft !== null && <Stat label="Installments left" value={settlement.installmentsLeft} />}
          </>
        )}
      </div>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-base">Payments</CardTitle>
          <Button size="sm" className="gap-1.5" onClick={() => setEditing("new")}><Plus className="w-4 h-4" /> Add payment</Button>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? <p className="text-sm text-muted-foreground">No payments recorded.</p> : (
            <ul className="divide-y">
              {payments.map((p) => (
                <li key={p.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-sm font-medium w-24">{p.paid_on}</span>
                  <span className="text-sm flex-1 min-w-[10rem]">{p.payee}
                    <span className="block text-xs text-muted-foreground">
                      {paymentTypeLabel(p.payment_type)}{p.paid_by_llc_id ? ` · ${llcShortName(p.paid_by_llc_id, llcByCode)}` : ""}{p.memo ? ` · ${p.memo}` : ""}
                    </span>
                  </span>
                  <span className="text-sm font-semibold">{formatMoney(p.amount)}</span>
                  <span className="flex gap-1">
                    <Button size="icon" variant="ghost" aria-label="Edit payment" onClick={() => setEditing(p)}><Pencil className="w-4 h-4" /></Button>
                    <Button size="icon" variant="ghost" aria-label="Remove payment" onClick={() => setRemoving(p)}><Trash2 className="w-4 h-4" /></Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <PaymentDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} legalCase={legalCase}
        payment={editing && editing !== "new" ? editing : null} llcs={llcs} />
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this payment?</AlertDialogTitle>
            <AlertDialogDescription>For a mistaken entry. The removal is kept in the case audit.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ── Documents ─────────────────────────────────────────────────────────────────

export function DocumentsTab({ legalCase, authorLabel }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const inputRef = useRef(null);
  const [queue, setQueue] = useState([]); // [{file, document_type, title, document_date}]
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const { data: docs = [] } = useQuery({ queryKey: ["lawsuit", legalCase.id, "documents"], queryFn: () => listDocuments(legalCase.id) });

  const addFiles = (fileList) => {
    const files = Array.from(fileList || []);
    const tooBig = files.filter((f) => f.size > MAX_DOCUMENT_BYTES);
    if (tooBig.length) toast({ title: "Over 50 MB", description: tooBig.map((f) => f.name).join(", "), variant: "destructive" });
    setQueue((q) => [...q, ...files.filter((f) => f.size <= MAX_DOCUMENT_BYTES)
      .map((file) => ({ file, document_type: "", title: "", document_date: "" }))]);
  };
  const setItem = (i, k, v) => setQueue((q) => q.map((it, j) => (j === i ? { ...it, [k]: v } : it)));

  const uploadAll = async () => {
    setBusy(true);
    const failed = [];
    for (const it of queue) {
      try {
        await uploadDocument({ caseId: legalCase.id, file: it.file, documentType: it.document_type, title: it.title, documentDate: it.document_date });
      } catch (e) {
        failed.push({ ...it, error: e.message });
      }
    }
    setBusy(false);
    setQueue(failed);
    qc.invalidateQueries({ queryKey: ["lawsuit", legalCase.id, "documents"] });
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
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["lawsuit", legalCase.id, "documents"] }); setDeleting(null); },
    onError: (e) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }),
  });

  const ready = queue.length > 0 && queue.every((it) => it.document_type);
  return (
    <div className="space-y-4">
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
        <p className="text-xs text-muted-foreground mt-2">Up to 50 MB per file. Choose a document type for each file.</p>
      </div>

      {queue.length > 0 && (
        <Card><CardContent className="pt-4 space-y-3">
          {queue.map((it, i) => (
            <div key={`${it.file.name}-${i}`} className="grid grid-cols-1 sm:grid-cols-[1fr_12rem_10rem_auto] gap-2 items-center">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{it.file.name}</p>
                <Input className="mt-1" placeholder="Title (optional)" value={it.title} onChange={(e) => setItem(i, "title", e.target.value)} />
                {it.error && <p className="text-xs text-red-600 mt-1">{it.error}</p>}
              </div>
              <Select value={it.document_type} onValueChange={(v) => setItem(i, "document_type", v)}>
                <SelectTrigger aria-label="Document type"><SelectValue placeholder="Document type *" /></SelectTrigger>
                <SelectContent>{DOCUMENT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
              <Input type="date" aria-label="Document date" value={it.document_date} onChange={(e) => setItem(i, "document_date", e.target.value)} />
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
              <Button size="icon" variant="ghost" aria-label="Delete document" onClick={() => setDeleting(d)}><Trash2 className="w-4 h-4" /></Button>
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
