import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { ChevronDown, ChevronRight, Pencil, StickyNote, XCircle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { formatServiceMonth, monthIndexOf } from "@/lib/bedLeasePayoutsDue";
import { canAdjustObligation, cancelReason, noteLines, parseAmount, reasonError } from "@/lib/bedLeasePayoutActions";
import ResidentNameLabel from "./ResidentNameLabel";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Every query that reads obligations (or the alerts/queue built from them).
const REFRESH_KEYS = [
  ["bed-lease-obligations"],
  ["bed-lease-monthly-owed"],
  ["bl-payout-dash-obligations"],
  ["bl-payouts-due-alerts"],
];

/** Lines of an obligation's notes, shown when the row's notes toggle is open. */
export function PayoutNotesBody({ notes }) {
  const lines = noteLines(notes);
  if (lines.length === 0) return null;
  return (
    <ul className="mt-1 mb-1 ml-1 space-y-0.5 text-xs text-muted-foreground border-l-2 pl-2">
      {lines.map((l, i) => <li key={i}>{l}</li>)}
    </ul>
  );
}

/**
 * Edit amount / Cancel / Notes buttons for one obligation row.
 *
 * `obligation` needs { id, status, amount_owed, notes }. Edit and Cancel render
 * only for pending_mc rows; the notes toggle renders whenever there are notes.
 * The parent owns `notesOpen` and renders <PayoutNotesBody> under the row.
 */
export function PayoutRowActions({ obligation, label, notesOpen, onToggleNotes }) {
  const [mode, setMode] = useState(null); // "edit" | "cancel" | null
  const hasNotes = noteLines(obligation?.notes).length > 0;
  const adjustable = canAdjustObligation(obligation);
  if (!hasNotes && !adjustable) return null;

  const stop = e => { e.preventDefault(); e.stopPropagation(); };
  return (
    <>
      <span className="inline-flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
        {hasNotes && (
          <Button type="button" size="icon" variant="ghost" className="h-6 w-6"
            title={notesOpen ? "Hide notes" : "Show notes"} aria-label="Toggle notes"
            onClick={e => { stop(e); onToggleNotes?.(); }}>
            <StickyNote className={`w-3.5 h-3.5 ${notesOpen ? "text-primary" : "text-muted-foreground"}`} />
          </Button>
        )}
        {adjustable && (
          <>
            <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs"
              onClick={e => { stop(e); setMode("edit"); }}>
              <Pencil className="w-3 h-3 mr-1" /> Edit amount
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs text-red-600 hover:text-red-700"
              onClick={e => { stop(e); setMode("cancel"); }}>
              <XCircle className="w-3 h-3 mr-1" /> Cancel
            </Button>
          </>
        )}
      </span>
      {mode && (
        <PayoutAdjustDialog mode={mode} obligation={obligation} label={label} onClose={() => setMode(null)} />
      )}
    </>
  );
}

/** Reason-required dialog for "edit" (new amount) or "cancel". Calls the RPCs. */
export function PayoutAdjustDialog({ mode, obligation, label, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isEdit = mode === "edit";
  const current = Number(obligation.amount_owed) || 0;
  const [amount, setAmount] = useState(current.toFixed(2));
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);

  const newAmount = parseAmount(amount);
  const amountErr = isEdit
    ? newAmount == null ? "Enter an amount greater than zero"
      : newAmount === current ? "That is the current amount" : null
    : null;
  const rsnErr = reasonError(reason);
  const invalid = !!amountErr || !!rsnErr;

  async function save() {
    setTouched(true);
    if (invalid) return;
    setSubmitting(true);
    const { error } = isEdit
      ? await supabase.rpc("bed_lease_payout_edit_amount", {
          p_obligation_id: obligation.id, p_new_amount: newAmount, p_reason: reason.trim(),
        })
      : await supabase.rpc("bed_lease_payout_cancel", {
          p_obligation_id: obligation.id, p_reason: reason.trim(),
        });
    setSubmitting(false);
    if (error) {
      toast({ title: isEdit ? "Couldn't edit payout" : "Couldn't cancel payout", description: error.message, variant: "destructive" });
      return;
    }
    toast({
      title: isEdit ? "Payout amount updated" : "Payout cancelled",
      description: isEdit ? `${label} · ${usd.format(current)} → ${usd.format(newAmount)}` : label,
    });
    for (const queryKey of REFRESH_KEYS) qc.invalidateQueries({ queryKey });
    onClose();
  }

  return (
    <Dialog open onOpenChange={o => { if (!o && !submitting) onClose(); }}>
      <DialogContent className="max-w-md" onClick={e => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit payout amount" : "Cancel payout"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {label} · currently <span className="font-medium text-foreground">{usd.format(current)}</span>
          </p>
          {!isEdit && (
            <p className="text-xs text-muted-foreground">
              The payout is marked cancelled and kept on record with your reason. It will no longer appear in Ready to Pay or Payouts Due.
            </p>
          )}
          {isEdit && (
            <div className="space-y-1">
              <Label htmlFor="adj-amount">New amount</Label>
              <Input id="adj-amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
              {touched && amountErr && <p className="text-xs text-red-600">{amountErr}</p>}
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="adj-reason">Reason (required)</Label>
            <Textarea id="adj-reason" rows={3} value={reason} onChange={e => setReason(e.target.value)}
              placeholder={isEdit ? "Why is the amount changing?" : "Why is this payout not being made?"} />
            {touched && rsnErr && <p className="text-xs text-red-600">{rsnErr}</p>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Back</Button>
          <Button variant={isEdit ? "default" : "destructive"} onClick={save} disabled={submitting}>
            {submitting ? "Saving…" : isEdit ? "Save amount" : "Cancel payout"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Collapsed "Cancelled" section: cancelled obligations with their reason.
 * `homeNameFor` is optional (the dashboard shows the home, the home page doesn't).
 */
export function CancelledPayoutsSection({ obligations, residentNameFor, homeNameFor }) {
  const [open, setOpen] = useState(false);
  const rows = [...(obligations || [])].sort(
    (a, b) => (monthIndexOf(b.service_month) ?? -Infinity) - (monthIndexOf(a.service_month) ?? -Infinity),
  );
  if (rows.length === 0) return null;
  const total = rows.reduce((s, o) => s + (Number(o.amount_owed) || 0), 0);

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 mb-4">
      <div className="flex items-center justify-between cursor-pointer select-none" onClick={() => setOpen(v => !v)}>
        <span className="text-sm font-semibold text-slate-700 flex items-center gap-1">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          Cancelled ({rows.length})
        </span>
        <span className="text-sm font-semibold text-slate-500 line-through">{usd.format(total)}</span>
      </div>
      {open && (
        <div className="divide-y divide-slate-200 mt-2">
          {rows.map(o => (
            <div key={o.id} className="py-1.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="min-w-0 truncate">
                  <ResidentNameLabel id={o.resident_id} name={residentNameFor(o.resident_id)} />
                  {homeNameFor && <span className="text-xs text-muted-foreground"> · {homeNameFor(o.facility_id)}</span>}
                </span>
                <span className="text-xs text-muted-foreground shrink-0">{formatServiceMonth(monthIndexOf(o.service_month))}</span>
                <span className="font-medium shrink-0 line-through text-slate-500">{usd.format(Number(o.amount_owed) || 0)}</span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">{cancelReason(o.notes) || "No reason recorded"}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
