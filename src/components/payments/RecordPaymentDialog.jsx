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
import { defaultPaymentReference, ledgerMethodForStaff } from "@/lib/paymentDefaults";
import {
  PAYMENT_METHODS, PAYMENT_TYPES, methodConfig,
  getLlcs, getBankAccounts, getUnappliedAdjustments, getStaffLoans,
  getPaymentsForPeriod, getActiveStaff, getStaffPaymentMethod, recordContractorPayment,
} from "@/lib/paymentsData";
// The payout run speaks its own vocabulary — 'live_check' where the ledger says
// 'check' — and its own method/status lists are the ones
// disbursement_entry's CHECK constraints allow. Aliased rather than merged:
// the two really are different enumerations and collapsing them is how a
// payment gets recorded under a value the constraint rejects.
import {
  PAYMENT_METHODS as PAYOUT_METHODS,
  PAYMENT_STATUSES as PAYOUT_STATUSES,
  defaultMethodForEntry, paymentMethodLabel,
} from "@/lib/payoutRunState";
import {
  methodConfig as payoutMethodConfig, entryWarnings, REGISTER_METHOD,
} from "@/lib/payoutRun";
import { markPayoutRunPaid } from "@/lib/payoutRunsData";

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
 * Record one payment to one contractor.
 *
 * TWO MODES, one dialog, so the operator meets the same screen wherever they
 * start from:
 *
 *   • the LEDGER mode (default) — opened from the Payments screen's Outstanding
 *     tab, from the Payout Preview grid, and from the staff profile next to
 *     Payout History. It writes through record_contractor_payment.
 *
 *   • the PAYOUT-RUN mode — opened from one row of an approved payout run. The
 *     amounts on a run are already locked by the approval, so nothing about the
 *     money is editable here; what the operator is recording is HOW it went
 *     out. It writes through payout_run_mark_paid with exactly one entry id.
 *
 * They are split at the component boundary rather than branched inside one
 * body: the ledger form is unchanged by this, down to the hook order.
 */
export default function RecordPaymentDialog(props) {
  return props.payoutRun
    ? <PayoutRunEntryPayment {...props} />
    : <ContractorPaymentForm {...props} />;
}

/**
 * LEDGER MODE — record one contractor payment against the 1099 ledger.
 *
 * When it is opened from a row the worker, company and period are prefilled and
 * the worker is LOCKED — a row is a statement about one person, and letting the
 * picker drift off it is how the wrong person gets paid.
 *
 * Every save is TWO calls to record_contractor_payment: the first with
 * p_dry_run true, whose result is rendered as the confirm step, then the same
 * arguments with p_dry_run false. The operator confirms the numbers Postgres
 * computed, not the numbers this component computed.
 */
function ContractorPaymentForm({ row, staffId, staffName, onClose, onRecorded }) {
  const { toast } = useToast();

  // Locked to the row it was opened from, when there is one.
  const lockedStaffId = row?.staff_id || staffId || null;
  const lockedStaffName = row?.worker || staffName || null;

  const [pickedStaffId, setPickedStaffId] = useState(lockedStaffId || "");
  const [llcId, setLlcId] = useState(row?.llc_id || "");
  const [periodStart, setPeriodStart] = useState(row?.period_start || "");
  const [periodEnd, setPeriodEnd] = useState(row?.period_end || "");
  const [payDate, setPayDate] = useState(() => todayLA());
  // The worker's file says how they are normally paid. 'live_check' is the
  // scheduling vocabulary; this dialog speaks the ledger's. A row carries the
  // worker's method with it; opened from a staff profile, or once a worker is
  // picked in the dialog, it is read below (staffMethodQ) instead.
  const [method, setMethod] = useState(() => ledgerMethodForStaff(row?.payment_method));
  const [methodTouched, setMethodTouched] = useState(false);
  const [reference, setReference] = useState("");
  // Whether the operator has typed in the reference field. Until they do it
  // carries a suggestion that follows the pay date, bank and company; from the
  // first keystroke it is theirs and is never written over.
  const [referenceTouched, setReferenceTouched] = useState(false);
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
  // How this worker is normally paid, when the caller did not hand it over on a
  // row — the staff profile opens this dialog with a worker and nothing else,
  // and a worker picked in the dialog arrives the same way.
  const staffMethodQ = useQuery({
    queryKey: ["payments-staff-method", effectiveStaffId],
    queryFn: () => getStaffPaymentMethod(effectiveStaffId),
    enabled: !!effectiveStaffId && !row?.payment_method,
    staleTime: 5 * 60 * 1000,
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

  // The worker's standing method, once it is known. Applied only while the
  // operator has not chosen one themselves — this is a default, not a rule: a
  // direct-deposit worker is sometimes handed a check.
  const staffDefaultMethod = ledgerMethodForStaff(staffMethodQ.data);
  useEffect(() => {
    if (methodTouched || !staffDefaultMethod) return;
    setMethod(staffDefaultMethod);
  }, [staffDefaultMethod, methodTouched]);

  const selectedBank = (bankQ.data || []).find((b) => b.id === bankAccountId) || null;
  const selectedLlcName = (llcQ.data || []).find((l) => l.llc_id === llcId)?.name || null;

  // The suggested reference. Wells Fargo Direct Pay issues no trace number at
  // scheduling time, so an ACH has nothing to copy — and an operator asked to
  // invent one every time will eventually invent nothing. This builds one out
  // of what is already on the screen, and follows the pay date, the bank and
  // the company while the operator has not typed their own.
  const suggestedReference = useMemo(
    () => defaultPaymentReference({
      method,
      payDate,
      bankName: selectedBank?.bank_name,
      llcName: selectedLlcName,
    }),
    [method, payDate, selectedBank?.bank_name, selectedLlcName],
  );
  useEffect(() => {
    if (referenceTouched) return;
    // '' for a check, which CLEARS the field: a generated ACH code left sitting
    // in the check-number box would be recorded as a check number.
    setReference(suggestedReference);
  }, [suggestedReference, referenceTouched]);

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
                <Select
                  value={method}
                  onValueChange={(v) => { setMethodTouched(true); setMethod(v); }}
                >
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
                  onChange={(e) => { setReferenceTouched(true); setReference(e.target.value); }}
                  placeholder={cfg.referenceLabel}
                />
                {referenceMissing ? (
                  <p className="mt-1 text-xs text-red-600">
                    {method === "check"
                      ? "A check needs its check number."
                      : "An ACH payment needs its reference or trace number."}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Used to match this payment to a line on the bank statement. One bank payment
                    covering several people should carry the SAME reference on each of them.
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
                          {a.service_date && (
                            <span className="font-medium"> · for {fmtDate(a.service_date)}</span>
                          )}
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

/* ─────────────────────── PAYOUT-RUN MODE ─────────────────────── */

/**
 * Record the payment for ONE worker on an approved payout run.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * payout_run_mark_paid has always accepted `p_entry_ids uuid[]`, so paying one
 * person has been supported at the database layer since the run was built. The
 * screen only ever offered the whole group: one button that marked every
 * direct-deposit worker on the run paid, with nothing selected and nothing
 * confirmed. That is how somebody approves twelve payments having made eight in
 * the bank.
 *
 * ── WHAT IS AND IS NOT EDITABLE ─────────────────────────────────────────────
 * Nothing about the money. The gross, the adjustments and the net were locked
 * when the run was approved, and re-deriving them here would let the screen
 * disagree with the run it belongs to. What is editable is how the money went
 * out: method, reference, bank account, date, status, note — exactly
 * payout_run_mark_paid's arguments and nothing besides.
 *
 * ── THE CONFIRM STEP ────────────────────────────────────────────────────────
 * The ledger mode's confirm step renders a Postgres DRY RUN.
 * payout_run_mark_paid has no dry run, so this one is built from the run's own
 * locked line — and says so. It is a re-read of what is about to be written,
 * not an independent calculation.
 *
 * When the worker still has OPEN days for the period, the confirm step names
 * the dates and will not enable the button until they are acknowledged. That is
 * the same house rule /payments enforces on its Outstanding tab; here it slows
 * the decision down rather than removing it, because a worker occasionally does
 * have to be paid before a timesheet lands, and that is a judgement made one
 * person at a time.
 */
function PayoutRunEntryPayment({ payoutRun, entry, openDays, onClose, onRecorded }) {
  const { toast } = useToast();
  const [method, setMethod] = useState(() => defaultMethodForEntry(entry) || "");
  const [paidDate, setPaidDate] = useState(() => todayLA());
  const [reference, setReference] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("sent");
  const [bankAccountId, setBankAccountId] = useState(() => entry?.bank_account_id || "");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const cfg = payoutMethodConfig(method);
  const referenceMissing = cfg.referenceRequired && reference.trim().length === 0;
  const warnings = useMemo(() => entryWarnings(entry), [entry]);
  const accounts = useMemo(
    () => (Array.isArray(entry?.bank_accounts) ? entry.bank_accounts : []),
    [entry],
  );
  const open = Number(openDays?.n) > 0 ? openDays : null;
  const openDateList = (open?.dates || []).map(fmtDate).join(", ");

  const canReview = !!method && !!paidDate && !referenceMissing && !busy;
  const canRecord = canReview && (!open || acknowledged);

  async function commit() {
    setBusy(true);
    setError(null);
    try {
      const res = await markPayoutRunPaid({
        batchId: payoutRun.batchId,
        // ONE entry. The whole point.
        entryIds: [entry.entry_id],
        method,
        paidDate,
        reference: reference.trim(),
        paymentStatus,
        note: note.trim(),
        bankAccountId: bankAccountId || null,
      });
      toast({
        title: `Payment recorded · ${money(entry.net_disbursement)}`,
        description:
          `${entry.staff_name} · ${payoutRun.companyName} · ${cfg.referenceLabel}`
          + `${reference.trim() ? ` ${reference.trim()}` : ""}`
          + ` — ${res?.timecards_settled ?? 0} time report day(s) settled`
          + (res?.entries_awaiting_payment
            ? `, ${res.entries_awaiting_payment} worker(s) still to pay on this run`
            : ", every worker on this run is now paid"),
      });
      await onRecorded?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose?.(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {confirming ? "Confirm this payment" : "Record payment"} · {entry?.staff_name}
          </DialogTitle>
        </DialogHeader>

        {/* The locked line. Identical in both steps — the amount never moves,
            so there is no reason to show it two different ways. */}
        <div className="rounded-md border border-border bg-muted/40 p-4">
          <div className="text-2xl font-semibold tabular-nums">{money(entry?.net_disbursement)}</div>
          <div className="text-sm text-muted-foreground">
            {payoutRun.companyName} · {entry?.facility_name || "no home"} ·{" "}
            {fmtDate(payoutRun.periodStart)} – {fmtDate(payoutRun.periodEnd)}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Days × rate</dt>
            <dd className="text-right tabular-nums">
              {entry?.days_worked ?? "—"} × {entry?.rate == null ? "—" : money(entry.rate)}
            </dd>
            <dt className="text-muted-foreground">Gross</dt>
            <dd className="text-right tabular-nums">{money(entry?.gross_disbursement)}</dd>
            <dt className="text-muted-foreground">Adjustments</dt>
            <dd className="text-right tabular-nums">{money(entry?.adjustments_total)}</dd>
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            Locked when this run was approved. Change an amount by voiding the run's approval, not
            here.
          </p>
        </div>

        {confirming ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-md border border-border p-3 text-sm">
              <div className="mb-1 font-medium">Recording this will:</div>
              <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                <li>
                  pay <span className="font-medium text-foreground">{entry?.staff_name}</span>{" "}
                  {money(entry?.net_disbursement)} by {paymentMethodLabel(method)}
                  {reference.trim() ? ` (${reference.trim()})` : ""} on {fmtDate(paidDate)}
                </li>
                <li>
                  write the check-register row as{" "}
                  <span className="font-medium text-foreground">{REGISTER_METHOD[method] || method}</span>{" "}
                  and the matching 1099 ledger row
                </li>
                <li>settle this worker's approved time reports for the period to this run</li>
                <li>leave every other worker on this run exactly as they are</li>
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                These numbers are the run's own locked line read back — payout_run_mark_paid has no
                dry run to check them against.
              </p>
            </div>

            {open && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4" />
                  {entry?.staff_name} still has {open.n} scheduled day{open.n === 1 ? "" : "s"} open
                  for this period
                </div>
                <p className="mt-1">{openDateList || "—"}</p>
                <p className="mt-1">
                  No approved or paid timecard stands behind {open.n === 1 ? "that day" : "those days"}.
                  Paying now means a second payment if {open.n === 1 ? "it turns" : "they turn"} up on
                  a timecard later.
                </p>
                <label className="mt-2 flex cursor-pointer items-start gap-2 font-medium">
                  <Checkbox
                    checked={acknowledged}
                    onCheckedChange={(on) => setAcknowledged(on === true)}
                  />
                  <span>Pay {entry?.staff_name} anyway — I know these days are unsettled.</span>
                </label>
              </div>
            )}

            {warnings.length > 0 && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> This will still be recorded, but:
                </div>
                <ul className="mt-1 list-disc pl-5">
                  {warnings.map((w) => <li key={w}>{w}</li>)}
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
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger><SelectValue placeholder="Choose a method" /></SelectTrigger>
                  <SelectContent>
                    {PAYOUT_METHODS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Defaults from the worker's file; override it when the money went out another way.
                </p>
              </div>
              <div>
                <Label className="text-xs">Date paid</Label>
                <Input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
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
                  <p className="mt-1 text-xs text-red-600">A live check needs its check number.</p>
                )}
              </div>
              <div>
                <Label className="text-xs">Status</Label>
                <Select value={paymentStatus} onValueChange={setPaymentStatus}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYOUT_STATUSES
                      // 'pending' is not a payment and 'voided' is reached by
                      // voiding — mark_disbursement_entry_paid refuses both.
                      .filter((s) => s.value !== "pending" && s.value !== "voided")
                      .map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div>
              <Label className="text-xs">Bank account</Label>
              <Select value={bankAccountId} onValueChange={setBankAccountId}>
                <SelectTrigger>
                  <SelectValue placeholder={
                    accounts.length ? "Choose" : `No active account on ${payoutRun.companyName}`
                  } />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Only accounts belonging to {payoutRun.companyName}. Left blank, the run resolves the
                company's single active account.
              </p>
            </div>

            <div>
              <Label className="text-xs">Note (optional)</Label>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
            </div>

            {open && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4" />
                  {open.n} scheduled day{open.n === 1 ? "" : "s"} still open for this period
                </div>
                <p className="mt-1">{openDateList || "—"}</p>
                <p className="mt-1">
                  You will be asked to confirm this on the next step.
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
          {confirming ? (
            <>
              <Button
                variant="outline"
                onClick={() => { setConfirming(false); setError(null); }}
                disabled={busy}
              >
                <ArrowLeft className="mr-2 h-4 w-4" /> Back
              </Button>
              <Button onClick={commit} disabled={!canRecord}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Record {money(entry?.net_disbursement)}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={() => setConfirming(true)} disabled={!canReview}>Review</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
