import React, { useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  pauseStaffLoan, resumeStaffLoan, setStaffLoanInstallment,
  recordLoanCashPayment, writeOffStaffLoan, LOAN_METHODS,
} from "@/lib/loansData";
import { formatMoney } from "@/lib/loanDisplay";

/**
 * The five things that can be done to an existing loan. Each one is a single
 * RPC that records who did it and when; the validation messages the dialogs
 * show come back from that RPC rather than being re-implemented here, so the
 * screen cannot be more permissive than the database.
 */

function Shell({ title, description, children, onClose, onConfirm, confirmLabel, busy, disabled, error, destructive }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="space-y-3">
          {children}
          {error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
              {error}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={onConfirm} disabled={busy || disabled}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Shared submit path: an { ok: false, error } result renders, it does not throw. */
function useAction(onDone, onClose) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (fn, successTitle, successBody) => {
    setBusy(true); setError(null);
    try {
      const result = await fn();
      if (!result?.ok) { setError(result?.error || "That did not work."); return; }
      toast({ title: successTitle, description: successBody?.(result) });
      await onDone?.(result);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  };
  return { busy, error, run };
}

export function PauseLoanDialog({ loan, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction(onDone, onClose);
  return (
    <Shell
      title="Pause deductions"
      description="No payout run will take an installment until this advance is resumed. Nothing already deducted changes."
      confirmLabel="Pause" busy={busy} error={error} disabled={!reason.trim()}
      onClose={onClose}
      onConfirm={() => run(() => pauseStaffLoan(loan.id, reason.trim()), "Advance paused")}
    >
      <div>
        <Label className="text-xs">Why <span className="text-red-600">*</span></Label>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
          placeholder="On unpaid leave, disputing the balance, hardship…" />
      </div>
    </Shell>
  );
}

export function ResumeLoanDialog({ loan, onClose, onDone }) {
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction(onDone, onClose);
  return (
    <Shell
      title="Resume deductions"
      description={`Installments start again from the next pay period. ${formatMoney(loan.balance_remaining)} is still owed.`}
      confirmLabel="Resume" busy={busy} error={error}
      onClose={onClose}
      onConfirm={() => run(() => resumeStaffLoan(loan.id, note.trim() || null), "Advance resumed")}
    >
      <div>
        <Label className="text-xs">Note</Label>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      </div>
    </Shell>
  );
}

export function ChangeInstallmentDialog({ loan, onClose, onDone }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction(onDone, onClose);
  return (
    <Shell
      title="Change the installment amount"
      description="This applies to future pay periods only."
      confirmLabel="Change" busy={busy} error={error} disabled={!amount}
      onClose={onClose}
      onConfirm={() => run(
        () => setStaffLoanInstallment(loan.id, amount, reason.trim() || null),
        "Installment changed",
        (r) => `${formatMoney(r.previous_installment_amount)} → ${formatMoney(r.installment_amount)} from the next period.`,
      )}
    >
      <div className="rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        Periods already deducted are not touched, and the balance does not move. The
        {" "}{loan.installment_rows === 1 ? "one installment" : `${loan.installment_rows} installments`}
        {" "}already taken stay exactly as recorded.
      </div>
      <div>
        <Label className="text-xs">
          New installment <span className="text-red-600">*</span>
          <span className="ml-2 font-normal text-muted-foreground">
            currently {formatMoney(loan.installment_amount)}, balance {formatMoney(loan.balance_remaining)}
          </span>
        </Label>
        <Input type="number" step="0.01" min="0" inputMode="decimal"
          value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div>
        <Label className="text-xs">Why</Label>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
      </div>
    </Shell>
  );
}

export function RecordCashPaymentDialog({ loan, onClose, onDone }) {
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(() => todayLA());
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction(onDone, onClose);
  return (
    <Shell
      title="Record a payment made outside a payout"
      description="Money the worker handed back directly — it never came off a payout."
      confirmLabel="Record payment" busy={busy} error={error} disabled={!amount || !paidOn}
      onClose={onClose}
      onConfirm={() => run(
        () => recordLoanCashPayment({
          loanId: loan.id, amount, paidOn, method,
          reference: reference.trim() || null, note: note.trim() || null,
        }),
        "Payment recorded",
        (r) => `Balance is now ${formatMoney(r.balance_remaining)}.`,
      )}
    >
      <div className="rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        This is not an installment: it reduces the balance without moving the installment
        counter, because no payout was involved. The next payroll deduction is capped at
        whatever is left after it.
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs">
            Amount <span className="text-red-600">*</span>
            <span className="ml-2 font-normal text-muted-foreground">
              max {formatMoney(loan.balance_remaining)}
            </span>
          </Label>
          <Input type="number" step="0.01" min="0" inputMode="decimal"
            value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div>
          <Label className="text-xs">Date received <span className="text-red-600">*</span></Label>
          <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="text-xs">How</Label>
          <Select value={method} onValueChange={setMethod}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {LOAN_METHODS.map((m) => (
                <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Reference</Label>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      <div>
        <Label className="text-xs">Note</Label>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      </div>
    </Shell>
  );
}

export function WriteOffLoanDialog({ loan, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction(onDone, onClose);
  return (
    <Shell
      title="Write off the balance"
      description={`${formatMoney(loan.balance_remaining)} is still owed on this advance.`}
      confirmLabel="Write off" busy={busy} error={error} disabled={!reason.trim()} destructive
      onClose={onClose}
      onConfirm={() => run(
        () => writeOffStaffLoan(loan.id, reason.trim()),
        "Advance written off",
        (r) => `${formatMoney(r.written_off_amount)} forgiven.`,
      )}
    >
      <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          The balance goes to zero and no payout run deducts against this advance again. Every
          deduction already taken stays exactly where it is, and the amount forgiven is kept
          on the advance so it can still be read afterwards.
        </span>
      </div>
      <div>
        <Label className="text-xs">Why <span className="text-red-600">*</span></Label>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
          placeholder="Left the company and is not collectable, settled for less, owner decision…" />
      </div>
    </Shell>
  );
}
