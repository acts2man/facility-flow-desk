import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Info } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { addStaffLoan, getLlcs } from "@/lib/paymentsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Create a repayable worker loan.
 *
 * THE RULE THIS DIALOG STATES OUT LOUD: nothing is deducted automatically. A
 * staff_loan row is a record of what is owed, not a standing instruction. An
 * installment is written only when a payment is recorded against the loan, and
 * the person recording it chooses the amount. That is deliberate — a loan that
 * silently deducted itself on a schedule would take money from a payout nobody
 * looked at.
 *
 * "First pay date" is collected for the same reason: it tells the office when
 * to START taking the installment. It is guidance on this record, not a trigger.
 */
export default function AddLoanDialog({ staffId, staffName, onClose, onCreated }) {
  const { toast } = useToast();
  const [description, setDescription] = useState("");
  const [principal, setPrincipal] = useState("");
  const [installment, setInstallment] = useState("");
  const [count, setCount] = useState("");
  const [firstPayDate, setFirstPayDate] = useState(() => todayLA());
  const [llcId, setLlcId] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });

  const principalNum = Number(principal) || 0;
  const installmentNum = Number(installment) || 0;
  const countNum = Number(count) || 0;

  // What the schedule actually covers. An installment plan that comes up short
  // is legal — the last one is just bigger — but the operator should see it
  // before saving rather than discovering it on the final payout.
  const scheduled = useMemo(() => installmentNum * countNum, [installmentNum, countNum]);
  const shortfall = principalNum - scheduled;

  const canSave = !!staffId && principalNum > 0 && installmentNum > 0 && countNum > 0
    && !!llcId && !busy;

  async function handleSave() {
    if (!canSave) return;
    setBusy(true); setError(null);
    try {
      const loan = await addStaffLoan({
        staffId,
        llcId,
        description: description.trim()
          || `Advance ${firstPayDate ? firstPayDate : ""}`.trim(),
        principal: principalNum,
        installmentAmount: installmentNum,
        totalInstallments: countNum,
        // The first pay date is guidance, not a schedule the database acts on,
        // so it is carried in the notes rather than into a column that would
        // imply something automatic happens on that date.
        notes: [
          firstPayDate ? `Start taking installments from ${firstPayDate}.` : null,
          notes.trim() || null,
        ].filter(Boolean).join(" "),
      });
      toast({
        title: `Loan added · ${money(principalNum)}`,
        description:
          `${countNum} × ${money(installmentNum)} — nothing is deducted until a payment `
          + "is recorded against it.",
      });
      await onCreated?.(loan);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add loan{staffName ? ` · ${staffName}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-medium text-foreground">Nothing is deducted automatically.</span>{" "}
              This records what is owed. An installment is written only when a payment is recorded
              against this loan, and whoever records it chooses the amount. The first pay date below
              says when to start taking it — it does not make it happen.
            </span>
          </div>

          <div>
            <Label className="text-xs">Description</Label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What the advance was for"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Principal <span className="text-red-600">*</span></Label>
              <Input
                type="number" step="0.01" min="0" inputMode="decimal"
                value={principal} onChange={(e) => setPrincipal(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Installment <span className="text-red-600">*</span></Label>
              <Input
                type="number" step="0.01" min="0" inputMode="decimal"
                value={installment} onChange={(e) => setInstallment(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs"># of installments <span className="text-red-600">*</span></Label>
              <Input
                type="number" step="1" min="1" inputMode="numeric"
                value={count} onChange={(e) => setCount(e.target.value)}
              />
            </div>
          </div>

          {principalNum > 0 && installmentNum > 0 && countNum > 0 && (
            <p className="-mt-2 text-xs text-muted-foreground">
              {countNum} × {money(installmentNum)} = {money(scheduled)}
              {Math.abs(shortfall) >= 0.01 && (
                <span className="text-amber-700 dark:text-amber-400">
                  {" "}— {shortfall > 0
                    ? `${money(shortfall)} short of the principal; the last installment will be larger.`
                    : `${money(-shortfall)} more than the principal; the last installment will be smaller.`}
                </span>
              )}
            </p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">First pay date</Label>
              <Input type="date" value={firstPayDate} onChange={(e) => setFirstPayDate(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Lending company <span className="text-red-600">*</span></Label>
              <Select value={llcId} onValueChange={setLlcId}>
                <SelectTrigger><SelectValue placeholder="Choose a company" /></SelectTrigger>
                <SelectContent>
                  {(llcQ.data || []).map((l) => (
                    <SelectItem key={l.llc_id} value={l.llc_id}>{l.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                The company whose money went out. The repayment comes back to it.
              </p>
            </div>
          </div>

          <div>
            <Label className="text-xs">Notes</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>

          {error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Add loan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
