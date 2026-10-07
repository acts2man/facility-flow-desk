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
import {
  createStaffLoan, getLendingLlcs, getUpcomingPayPeriods, getLoanEligibleStaff, LOAN_METHODS,
} from "@/lib/loansData";
import { llcShortName } from "@/lib/llcLabel";
import { formatMoney, shortDate, plannedShortfall } from "@/lib/loanDisplay";

/**
 * Record a worker advance.
 *
 * ── WHAT THIS FORM INSISTS ON, AND WHY ─────────────────────────────────────
 * The LENDING COMPANY is required. It is whose money went out, and it decides
 * which company's payout the repayment comes off and which 1099 it lands on. It
 * is not the same question as where the worker happens to work: Pene Rokovada's
 * advance came from Legacy Senior Care LLC while she works at Legacy Lane
 * Senior Living, and getting that wrong repays one company out of another's
 * money. The RPC refuses a loan without it.
 *
 * The FIRST PAY PERIOD is a real field, not a note. Until this screen existed
 * the start of deductions lived only as English in the notes ("first deduction
 * on the 09/11/26 pay date"), which no query can read — so the payout preview
 * offered an installment on the very next period regardless. Leaving it blank
 * keeps that older behaviour: the next period is fair game.
 *
 * Unlike the dialog this replaces, nothing here writes to staff_loan directly.
 * staff_loan_create validates and records who created it.
 */
export default function LoanFormDialog({ staffId, staffName, onClose, onCreated }) {
  const { toast } = useToast();
  const [worker, setWorker] = useState(staffId || "");
  const [llcId, setLlcId] = useState("");
  const [description, setDescription] = useState("");
  const [principal, setPrincipal] = useState("");
  const [advancedOn, setAdvancedOn] = useState(() => todayLA());
  const [method, setMethod] = useState("check");
  const [reference, setReference] = useState("");
  const [installment, setInstallment] = useState("");
  const [count, setCount] = useState("");
  const [firstPeriod, setFirstPeriod] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const llcQ = useQuery({ queryKey: ["loan-llcs"], queryFn: getLendingLlcs, staleTime: 5 * 60 * 1000 });
  const periodQ = useQuery({
    queryKey: ["loan-pay-periods"],
    queryFn: () => getUpcomingPayPeriods(todayLA()),
    staleTime: 5 * 60 * 1000,
  });
  const staffQ = useQuery({
    queryKey: ["loan-eligible-staff"],
    queryFn: getLoanEligibleStaff,
    enabled: !staffId,
    staleTime: 5 * 60 * 1000,
  });

  const methodConfig = useMemo(
    () => LOAN_METHODS.find((m) => m.value === method) || LOAN_METHODS[0],
    [method],
  );

  // The plan check runs on the typed strings, through the same exact-money code
  // the rest of the feature uses — no float arithmetic anywhere near it.
  const plan = useMemo(() => {
    if (!principal || !installment || !count) return null;
    return plannedShortfall({
      installment_amount: installment,
      total_installments: Number(count),
      original_principal: principal,
    });
  }, [principal, installment, count]);

  const canSave = !!worker && !!llcId && !!principal && !!installment && !!count && !busy;

  async function handleSave() {
    if (!canSave) return;
    setBusy(true); setError(null);
    try {
      const [ps, pe] = firstPeriod ? firstPeriod.split("|") : [null, null];
      const result = await createStaffLoan({
        staffId: worker,
        llcId,
        // Amounts go over as the typed decimal strings. Postgres parses them
        // into numeric; turning them into JS numbers first would put a float in
        // the path of a balance for no reason.
        principal,
        installmentAmount: installment,
        totalInstallments: Number(count),
        advancedOn: advancedOn || null,
        advanceMethod: method,
        advanceReference: reference.trim() || null,
        firstPeriodStart: ps,
        firstPeriodEnd: pe,
        description: description.trim() || null,
        notes: notes.trim() || null,
      });
      if (!result?.ok) { setError(result?.error || "The advance could not be created."); return; }
      toast({
        title: `Advance added · ${formatMoney(principal)}`,
        description: `${result.worker} · lent by ${result.llc_name}. The repayment comes back to that company.`,
      });
      await onCreated?.(result);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add advance{staffName ? ` · ${staffName}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              The <span className="font-medium text-foreground">lending company</span> is whose money
              went out. The repayment comes off that company&apos;s payout and lands on that
              company&apos;s 1099 — not whichever company happened to give this worker the most days.
            </span>
          </div>

          {!staffId && (
            <div>
              <Label className="text-xs">Worker <span className="text-red-600">*</span></Label>
              <Select value={worker} onValueChange={setWorker}>
                <SelectTrigger><SelectValue placeholder="Choose a worker" /></SelectTrigger>
                <SelectContent>
                  {(staffQ.data || []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div>
            <Label className="text-xs">Lending company <span className="text-red-600">*</span></Label>
            <Select value={llcId} onValueChange={setLlcId}>
              <SelectTrigger><SelectValue placeholder="Choose the company whose money went out" /></SelectTrigger>
              <SelectContent>
                {(llcQ.data || []).map((l) => (
                  <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">What the advance was for</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label className="text-xs">Amount advanced <span className="text-red-600">*</span></Label>
              <Input
                type="number" step="0.01" min="0" inputMode="decimal"
                value={principal} onChange={(e) => setPrincipal(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Date advanced</Label>
              <Input type="date" value={advancedOn} onChange={(e) => setAdvancedOn(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">How it was paid</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {LOAN_METHODS.map((m) => (
                    <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label className="text-xs">{methodConfig.referenceLabel}</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label className="text-xs">Installment amount <span className="text-red-600">*</span></Label>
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
            <div>
              <Label className="text-xs">First pay period to deduct from</Label>
              <Select value={firstPeriod} onValueChange={setFirstPeriod}>
                <SelectTrigger><SelectValue placeholder="The next one" /></SelectTrigger>
                <SelectContent>
                  {(periodQ.data || []).map((p) => (
                    <SelectItem key={p.period_start} value={`${p.period_start}|${p.period_end}`}>
                      {shortDate(p.period_start)}–{shortDate(p.period_end)}
                      {p.pay_date ? ` · paid ${shortDate(p.pay_date)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {plan && (
            <p className="-mt-1 text-xs text-amber-700 dark:text-amber-400">
              {plan.title}. {plan.detail}
            </p>
          )}

          <div>
            <Label className="text-xs">Note</Label>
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
            Add advance
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
