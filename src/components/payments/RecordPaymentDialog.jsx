import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle, ArrowLeft, Info } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  PAYMENT_METHODS, PAYMENT_TYPES, methodConfig,
  getLlcs, getBankAccounts, getUnappliedAdjustments, getStaffLoans,
  getPaymentsForPeriod, getActiveStaff, recordContractorPayment,
} from "@/lib/paymentsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

// An adjustment's SIGNED contribution, derived from adjustment_type rather than
// read off the stored amount — the same rule record_contractor_payment applies
// in Postgres. A deduction typed in as a positive number would otherwise be
// shown as adding to the payout, and the Net line on this dialog is what the
// operator checks the amount against.
function signedAmount(adj) {
  const n = Math.abs(Number(adj.amount) || 0);
  return adj.adjustment_type === "deduction" ? -n : n;
}

/**
 * Record one contractor payment.
 *
 * Opened from the Payments screen (Outstanding row or bulk), from the Payout
 * Preview grid, and from the staff profile next to Payout History. When it is
 * opened from a row the worker, company and period are prefilled and the worker
 * is LOCKED — a row is a statement about one person, and letting the picker
 * drift off it is how the wrong person gets paid.
 *
 * Every save is TWO calls to record_contractor_payment: the first with
 * p_dry_run true, whose result is rendered as the confirm step, then the same
 * arguments with p_dry_run false. The operator confirms the numbers Postgres
 * computed, not the numbers this component computed.
 */
export default function RecordPaymentDialog({ row, staffId, staffName, onClose, onRecorded }) {
  const { toast } = useToast();

  // Locked to the row it was opened from, when there is one.
  const lockedStaffId = row?.staff_id || staffId || null;
  const lockedStaffName = row?.worker || staffName || null;

  const [pickedStaffId, setPickedStaffId] = useState(lockedStaffId || "");
  const [llcId, setLlcId] = useState(row?.llc_id || "");
  const [periodStart, setPeriodStart] = useState(row?.period_start || "");
  const [periodEnd, setPeriodEnd] = useState(row?.period_end || "");
  const [payDate, setPayDate] = useState(() => todayLA());
  const [method, setMethod] = useState(() => {
    // The worker's file says how they are normally paid. 'live_check' is the
    // scheduling vocabulary; this dialog speaks the ledger's.
    const m = row?.payment_method;
    if (m === "live_check" || m === "check") return "check";
    if (m === "direct_deposit" || m === "ach") return "ach";
    if (m === "zelle" || m === "cash") return m;
    return "";
  });
  const [reference, setReference] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [gross, setGross] = useState(() =>
    row?.gross != null ? String(Number(row.gross).toFixed(2)) : "");
  const [adjIds, setAdjIds] = useState([]);
  const [loanId, setLoanId] = useState("");
  const [loanAmount, setLoanAmount] = useState("");
  const [paymentType, setPaymentType] = useState("contractor_payout");
  const [notes, setNotes] = useState("");

  const [preview, setPreview] = useState(null);   // the dry-run result
  const [error, setError] = useState(null);       // {ok:false, error} from either call
  const [busy, setBusy] = useState(false);

  const effectiveStaffId = lockedStaffId || pickedStaffId || null;

  const staffQ = useQuery({
    queryKey: ["payments-staff"], queryFn: getActiveStaff,
    enabled: !lockedStaffId, staleTime: 5 * 60 * 1000,
  });
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  const bankQ = useQuery({
    queryKey: ["payments-banks", llcId], queryFn: () => getBankAccounts(llcId), enabled: !!llcId,
  });
  const adjQ = useQuery({
    queryKey: ["payments-adjustments", effectiveStaffId, llcId],
    queryFn: () => getUnappliedAdjustments(effectiveStaffId, llcId),
    enabled: !!effectiveStaffId && !!llcId,
  });
  const loanQ = useQuery({
    queryKey: ["payments-loans", effectiveStaffId],
    queryFn: () => getStaffLoans(effectiveStaffId),
    enabled: !!effectiveStaffId,
  });
  // The duplicate WARNING (never a block). A period legitimately goes out as
  // two checks; the database has no unique constraint here for that reason.
  const dupQ = useQuery({
    queryKey: ["payments-dupes", effectiveStaffId, llcId, periodStart, periodEnd],
    queryFn: () => getPaymentsForPeriod({
      staffId: effectiveStaffId, llcId, periodStart, periodEnd,
    }),
    enabled: !!effectiveStaffId && !!llcId && !!periodStart && !!periodEnd,
  });

  const activeLoans = useMemo(
    () => (loanQ.data || []).filter((l) => l.status === "active" && Number(l.balance_remaining) > 0),
    [loanQ.data],
  );
  const selectedLoan = activeLoans.find((l) => l.id === loanId) || null;

  // A bank account belonging to another company is refused by the RPC, so drop
  // the selection whenever the company changes rather than sending it and
  // failing on the round trip.
  useEffect(() => { setBankAccountId(""); }, [llcId]);
  // Same for adjustments: the list is company-scoped, and a stale tick would be
  // an id the RPC rejects as belonging elsewhere.
  useEffect(() => { setAdjIds([]); }, [llcId, effectiveStaffId]);
  // Choosing a loan defaults the amount to its installment, capped at what is
  // actually still owed — the last installment of a loan is usually smaller.
  useEffect(() => {
    if (!selectedLoan) { setLoanAmount(""); return; }
    const inst = Number(selectedLoan.installment_amount) || 0;
    const bal = Number(selectedLoan.balance_remaining) || 0;
    setLoanAmount(String(Math.min(inst, bal).toFixed(2)));
  }, [loanId]);

  const adjTotal = useMemo(
    () => (adjQ.data || []).filter((a) => adjIds.includes(a.id)).reduce((s, a) => s + signedAmount(a), 0),
    [adjQ.data, adjIds],
  );
  const grossNum = Number(gross) || 0;
  const loanNum = Number(loanAmount) || 0;
  const net = grossNum + adjTotal - loanNum;

  const cfg = methodConfig(method);
  const referenceMissing = cfg.referenceRequired && reference.trim().length === 0;
  const canSubmit = !!effectiveStaffId && !!llcId && !!method && !!payDate
    && !referenceMissing && grossNum >= 0 && net >= 0 && !busy;

  const args = () => ({
    staffId: effectiveStaffId,
    llcId,
    // Both bounds or neither. An adjustment-only payment has no period, and the
    // RPC refuses a half-open one rather than silently settling the wrong days.
    periodStart: periodStart || null,
    periodEnd: periodEnd || null,
    payDate,
    method,
    reference: reference.trim(),
    bankAccountId: bankAccountId || null,
    gross: grossNum,
    adjustmentIds: adjIds,
    loanId: loanNum > 0 ? (loanId || null) : null,
    loanAmount: loanNum,
    paymentType,
    notes: notes.trim(),
  });

  async function runDryRun() {
    setBusy(true); setError(null);
    try {
      const res = await recordContractorPayment({ ...args(), dryRun: true });
      if (res?.ok) setPreview(res); else setError(res?.error || "The payment could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function commit() {
    setBusy(true); setError(null);
    try {
      const res = await recordContractorPayment({ ...args(), dryRun: false });
      if (!res?.ok) { setError(res?.error || "The payment could not be recorded."); return; }
      toast({
        title: `Payment recorded · ${money(res.net)}`,
        description:
          `${res.worker} · ${res.llc_name} · ${cfg.label}${res.reference ? ` ${res.reference}` : ""}`
          + ` — ${res.timecards_marked} day${res.timecards_marked === 1 ? "" : "s"} settled`
          + `, ${res.adjustments_applied} adjustment${res.adjustments_applied === 1 ? "" : "s"} applied`
          + (res.loan_installment_id ? ", loan installment taken" : ""),
      });
      await onRecorded?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  const dupes = dupQ.data || [];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {preview ? "Confirm this payment" : "Record payment"}
            {lockedStaffName ? ` · ${lockedStaffName}` : ""}
          </DialogTitle>
        </DialogHeader>

        {/* ── Confirm step. Every number here came back from Postgres in the
            dry run, not from this component's arithmetic. ─────────────────── */}
        {preview ? (
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-muted/40 p-4">
              <div className="text-2xl font-semibold tabular-nums">{money(preview.net)}</div>
              <div className="text-sm text-muted-foreground">
                {preview.worker} · {preview.llc_name} · {methodConfig(preview.method).label}
                {preview.reference ? ` ${preview.reference}` : ""} · {fmtDate(preview.pay_date)}
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Gross</dt>
              <dd className="text-right tabular-nums">{money(preview.gross)}</dd>
              <dt className="text-muted-foreground">Adjustments</dt>
              <dd className="text-right tabular-nums">{money(preview.adjustments_total)}</dd>
              <dt className="text-muted-foreground">Loan deduction</dt>
              <dd className="text-right tabular-nums">−{money(preview.loan_deduction)}</dd>
              <dt className="border-t border-border pt-1.5 font-semibold">Net</dt>
              <dd className="border-t border-border pt-1.5 text-right font-semibold tabular-nums">
                {money(preview.net)}
              </dd>
            </dl>

            <div className="rounded-md border border-border p-3 text-sm">
              <div className="mb-1 font-medium">Recording this will also:</div>
              <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                <li>
                  mark <span className="font-medium text-foreground">{preview.timecards_marked}</span> day
                  {preview.timecards_marked === 1 ? "" : "s"} paid
                  {preview.days ? ` (${preview.days} day${Number(preview.days) === 1 ? "" : "s"} at ${money(preview.rate)})` : ""}
                </li>
                <li>
                  apply <span className="font-medium text-foreground">{preview.adjustments_applied}</span> adjustment
                  {preview.adjustments_applied === 1 ? "" : "s"}
                </li>
                <li>
                  {preview.loan_installment_id
                    ? `take a ${money(preview.loan_deduction)} loan installment`
                    : "take no loan installment"}
                </li>
                <li>write the matching check-register row and the 1099 ledger row</li>
                {!preview.taxable_1099 && (
                  <li className="text-foreground">
                    record this as <span className="font-medium">not 1099 income</span> — a repayable advance
                  </li>
                )}
              </ul>
            </div>

            {(preview.warnings || []).length > 0 && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> This will still be recorded, but:
                </div>
                <ul className="mt-1 list-disc pl-5">
                  {preview.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
                {error}
              </div>
            )}
          </div>
        ) : (
          /* ── Entry step ─────────────────────────────────────────────────── */
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Worker</Label>
                {lockedStaffId ? (
                  <Input value={lockedStaffName || ""} readOnly className="bg-muted" />
                ) : (
                  <Select value={pickedStaffId} onValueChange={setPickedStaffId}>
                    <SelectTrigger><SelectValue placeholder="Choose a worker" /></SelectTrigger>
                    <SelectContent>
                      {(staffQ.data || []).map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div>
                <Label className="text-xs">Paying company</Label>
                <Select value={llcId} onValueChange={setLlcId}>
                  <SelectTrigger><SelectValue placeholder="Choose a company" /></SelectTrigger>
                  <SelectContent>
                    {(llcQ.data || []).map((l) => (
                      <SelectItem key={l.llc_id} value={l.llc_id}>{l.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Period start</Label>
                <Input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">Period end</Label>
                <Input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
              </div>
              <div>
                <Label className="text-xs">Pay date</Label>
                <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
              </div>
            </div>
            <p className="-mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                Clear both period dates for an adjustment-only payment or an advance — those settle
                no days. Give both or neither; a half-open period is refused.
                {(periodStart || periodEnd) && (
                  <button
                    type="button"
                    className="ml-1 underline"
                    onClick={() => { setPeriodStart(""); setPeriodEnd(""); }}
                  >
                    Clear period
                  </button>
                )}
              </span>
            </p>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">
                  {cfg.referenceLabel}{cfg.referenceRequired && <span className="text-red-600"> *</span>}
                </Label>
                <Input
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder={cfg.referenceLabel}
                />
                {referenceMissing && (
                  <p className="mt-1 text-xs text-red-600">
                    {method === "check"
                      ? "A check needs its check number."
                      : "An ACH payment needs its reference or trace number."}
                  </p>
                )}
              </div>
              <div>
                <Label className="text-xs">Bank account</Label>
                <Select value={bankAccountId} onValueChange={setBankAccountId} disabled={!llcId}>
                  <SelectTrigger>
                    <SelectValue placeholder={llcId ? "Choose" : "Pick a company first"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(bankQ.data || []).map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.account_name}{b.last_four ? ` ····${b.last_four}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Gross</Label>
                <Input
                  type="number" step="0.01" min="0" inputMode="decimal"
                  value={gross} onChange={(e) => setGross(e.target.value)}
                />
              </div>
              <div>
                <Label className="text-xs">Payment type</Label>
                <Select value={paymentType} onValueChange={setPaymentType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_TYPES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Adjustments — only ever the UNAPPLIED ones. An adjustment already
                applied has already been paid, and the RPC aborts on one. */}
            <div>
              <Label className="text-xs">Adjustments</Label>
              {!effectiveStaffId || !llcId ? (
                <p className="text-xs text-muted-foreground">Pick a worker and a company first.</p>
              ) : (adjQ.data || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nothing unapplied for this worker at this company.
                </p>
              ) : (
                <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                  {(adjQ.data || []).map((a) => (
                    <label key={a.id} className="flex cursor-pointer items-start gap-2 text-sm">
                      <Checkbox
                        checked={adjIds.includes(a.id)}
                        onCheckedChange={(on) =>
                          setAdjIds((prev) => (on ? [...prev, a.id] : prev.filter((x) => x !== a.id)))}
                      />
                      <span className="flex-1">
                        <span className={signedAmount(a) < 0 ? "text-red-700 dark:text-red-400" : ""}>
                          {signedAmount(a) < 0 ? "−" : "+"}{money(Math.abs(signedAmount(a)))}
                        </span>{" "}
                        {a.description}
                        <span className="block text-xs text-muted-foreground">
                          {fmtDate(a.period_start)} – {fmtDate(a.period_end)}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Loan. Nothing is ever deducted automatically — an installment is
                written only when a payment is recorded against the loan. */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Loan</Label>
                <Select value={loanId} onValueChange={setLoanId} disabled={!activeLoans.length}>
                  <SelectTrigger>
                    <SelectValue placeholder={activeLoans.length ? "No deduction" : "No active loans"} />
                  </SelectTrigger>
                  <SelectContent>
                    {activeLoans.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.description || "Loan"} · {money(l.balance_remaining)} left
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {loanId && (
                  <button
                    type="button"
                    className="mt-1 text-xs underline text-muted-foreground"
                    onClick={() => { setLoanId(""); setLoanAmount(""); }}
                  >
                    No deduction on this payment
                  </button>
                )}
              </div>
              <div>
                <Label className="text-xs">Loan amount</Label>
                <Input
                  type="number" step="0.01" min="0" inputMode="decimal"
                  value={loanAmount} onChange={(e) => setLoanAmount(e.target.value)}
                  disabled={!loanId}
                />
                {selectedLoan && loanNum > Number(selectedLoan.balance_remaining) && (
                  <p className="mt-1 text-xs text-red-600">
                    More than the {money(selectedLoan.balance_remaining)} still owed.
                  </p>
                )}
              </div>
            </div>

            <div>
              <Label className="text-xs">Notes</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
            </div>

            {/* The live Net line. */}
            <div className="rounded-md border border-border bg-muted/40 p-3">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-muted-foreground">
                  {money(grossNum)} gross {adjTotal < 0 ? "−" : "+"} {money(Math.abs(adjTotal))} adjustments
                  {loanNum > 0 ? ` − ${money(loanNum)} loan` : ""}
                </span>
                <span className="text-xl font-semibold tabular-nums">{money(net)}</span>
              </div>
              {net < 0 && (
                <p className="mt-1 text-xs text-red-600">
                  Net is negative. A payment cannot be negative — reduce the loan deduction or split
                  it across pay periods.
                </p>
              )}
            </div>

            {/* DUPLICATE WARNING — a warning, never a block. */}
            {dupes.length > 0 && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  A payment for this worker, company and period already exists
                </div>
                <ul className="mt-1 list-disc pl-5">
                  {dupes.map((d) => (
                    <li key={d.id}>
                      {methodConfig(d.method).label}
                      {d.reference ? ` #${d.reference}` : ""} · {money(d.net_amount)} on {fmtDate(d.pay_date)}
                    </li>
                  ))}
                </ul>
                <p className="mt-1">
                  Split payouts are normal — confirm this is a second check, not a duplicate.
                </p>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
                {error}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {preview ? (
            <>
              <Button variant="outline" onClick={() => { setPreview(null); setError(null); }} disabled={busy}>
                <ArrowLeft className="mr-2 h-4 w-4" /> Back
              </Button>
              <Button onClick={commit} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Record {money(preview.net)}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={runDryRun} disabled={!canSubmit}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Review
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
