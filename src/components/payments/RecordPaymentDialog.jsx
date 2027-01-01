import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, AlertTriangle, ArrowLeft, Info, HandCoins } from "lucide-react";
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
  getPaymentsForPeriod, getActiveStaff,
  getStaffPayoutFacts, getLoanAttachmentsForPeriod, getAchEnrollment,
  getOutstandingPayouts, getPaymentsForStaffPeriod, getCheckRegisterRowsByNumber,
  getStaffDepositHolders, getPayoutDefaultPayDate,
} from "@/lib/paymentsData";
import { findDuplicateCheckDifferentAccount } from "@/lib/checkRegisterSearch";
import { llcShortName } from "@/lib/llcLabel";
// Every query that lists who is owed is keyed under one root, and the two
// writes below refresh that root from their onSuccess. Neither this dialog
// nor its parent lists keys to invalidate — see src/lib/payoutQueries.js for
// the double payment that rule comes from.
import { payoutKeys } from "@/lib/payoutQueries";
import { useRecordContractorPayment, useMarkPayoutRunPaid } from "@/hooks/usePayoutMutations";
// The decisions this dialog used to leave to the operator's memory — which
// loan attaches and why the others don't, which adjustments belong to THIS
// period, who else owes this worker for it, whether the paying company is an
// override, who the bank payee actually is, and which method to preselect.
// Pure functions, tested in src/lib/__tests__/paymentDecisions.test.js.
import {
  LOAN_STATE, classifyLoansForPayment, loanSkipNote, composeNotes,
  partitionAdjustments, adjustmentPeriodLabel, companiesForPeriod,
  overrideExplanation, payeeNotice, defaultLedgerMethod, defaultPayoutRunMethod,
  llcNamer, homeList, defaultBankAccount,
  DUPLICATE_TONE, duplicateNotice, outstandingDaysFor, checkVerifyKey,
  depositHolderMap, depositHolderExplanation,
} from "@/lib/paymentDecisions";
import {
  OverrideNote, PayeeNoticeBox, CompaniesForPeriodBox, DepositHolderNote,
} from "./PaymentContextNotes";
import { BankAccountField } from "./BankAccountField";
// The one write this dialog makes OUTSIDE record_contractor_payment: the name
// the bank shows for an account, captured from the payee notice while the
// operator is looking at the bank screen. An UPDATE on the existing enrolment
// row only — it never creates one.
import { savePayeeNameAtBank } from "@/lib/achEnrollmentData";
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
 * One adjustment line. The period is ALWAYS on it — Torika Cowa had two rides
 * both reading "a Lyft ride", differing only by period and company.
 */
function AdjustmentLine({ adj, periodStart, periodEnd, checked, onChange, other = false }) {
  const neg = signedAmount(adj) < 0;
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={onChange} />
      <span className="flex-1">
        <span className={neg ? "text-red-700 dark:text-red-400" : ""}>
          {neg ? "−" : "+"}{money(Math.abs(signedAmount(adj)))}
        </span>{" "}
        {adj.description}
        <span className={`block text-xs ${other && periodStart ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}>
          {adjustmentPeriodLabel(adj, periodStart, periodEnd)}
          {adj.service_date && <span className="font-medium"> · for {fmtDate(adj.service_date)}</span>}
        </span>
      </span>
    </label>
  );
}

/**
 * What the success toast leads with. The row the operator recorded from is
 * behind the toast, and until this fix it was still there: the toast said
 * "recorded" and the screen said "owed", and the screen won. Now the queries
 * behind that screen have been refetched before the toast fires, so the toast
 * says what to EXPECT — and a row that is still there reads as a bug to
 * report, not as a save to repeat.
 *
 * Opened from a list row: the row is gone once the payment settled anything
 * (days or adjustments). Settled nothing: the row stays only if something is
 * still owed, and the toast says so rather than promising a removal. Opened
 * from a staff profile: there is no list, so it names what did refresh.
 */
function recordedTitle({ row, worker, result }) {
  const name = worker || row?.worker || "This worker";
  if (!row) return `Recorded. ${name}'s Payout History and 1099 totals have been refreshed.`;
  const settled = (Number(result?.timecards_marked) || 0) > 0
    || (Number(result?.adjustments_applied) || 0) > 0;
  if (settled) return `Recorded. ${name} has been removed from this list.`;
  return `Recorded. This payment settled no days — ${name} stays on this list only if something is still owed.`;
}

/**
 * The duplicate-payment notice. A warning, never a block — the Review and
 * Record buttons stay enabled either way. Tone comes from duplicateNotice():
 * amber for "a second check is plausible", red for "the days are already
 * settled and this would settle none".
 */
function DuplicateNotice({ notice, dupes }) {
  if (!notice || notice.tone === DUPLICATE_TONE.NONE || dupes.length === 0) return null;
  const red = notice.tone === DUPLICATE_TONE.REENTRY;
  const box = red
    ? "rounded-md border border-red-400 bg-red-50 p-3 text-xs text-red-900 dark:bg-red-950/40 dark:text-red-200"
    : "rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200";
  return (
    <div className={box} role={red ? "alert" : "status"} data-tone={notice.tone}>
      <div className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="h-3.5 w-3.5" />
        {notice.title}
      </div>
      <ul className="mt-1 list-disc pl-5">
        {dupes.map((d) => (
          <li key={d.id}>
            {methodConfig(d.method).label}
            {d.reference ? ` #${d.reference}` : ""} · {money(d.net_amount)} on {fmtDate(d.pay_date)}
            {(Number(d.days) || 0) > 0
              ? ` · settled ${Number(d.days)} day${Number(d.days) === 1 ? "" : "s"}`
              : " · settled no days"}
          </li>
        ))}
      </ul>
      <p className={`mt-1${red ? " font-medium" : ""}`}>{notice.body}</p>
    </div>
  );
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
  // The write. Its onSuccess refreshes every who-is-owed screen by prefix —
  // this component and its parent do no invalidating of their own.
  const recordM = useRecordContractorPayment();
  const queryClient = useQueryClient();

  // Locked to the row it was opened from, when there is one.
  const lockedStaffId = row?.staff_id || staffId || null;
  const lockedStaffName = row?.worker || staffName || null;

  const [pickedStaffId, setPickedStaffId] = useState(lockedStaffId || "");
  const [llcId, setLlcId] = useState(row?.llc_id || "");
  const [periodStart, setPeriodStart] = useState(row?.period_start || "");
  const [periodEnd, setPeriodEnd] = useState(row?.period_end || "");
  const [payDate, setPayDate] = useState(() => todayLA());
  // Until the operator picks a date themselves, the pay date follows the PAYOUT DAY of the
  // pay period (see payDateDefault below). Typing a date here ends that for good.
  const [payDateTouched, setPayDateTouched] = useState(false);
  // The worker's file says how they are normally paid. 'live_check' is the
  // scheduling vocabulary; this dialog speaks the ledger's. A row carries the
  // worker's method with it as a first guess; once the enrolment at the
  // selected company and the worker's file are read (factsQ / enrolQ below),
  // defaultLedgerMethod decides — the enrolment first, the file as fallback.
  const [method, setMethod] = useState(() => ledgerMethodForStaff(row?.payment_method));
  const [methodTouched, setMethodTouched] = useState(false);
  const [reference, setReference] = useState("");
  // Whether the operator has typed in the reference field. Until they do it
  // carries a suggestion that follows the pay date, bank and company; from the
  // first keystroke it is theirs and is never written over.
  const [referenceTouched, setReferenceTouched] = useState(false);
  const [bankAccountId, setBankAccountId] = useState("");
  // Whether the operator has chosen a bank account themselves. Until they do
  // the field carries the company's default — the one account when there is
  // only one, the same answer payout_default_bank_account() gives the RPC —
  // and is recomputed when the company changes. A choice is never overwritten.
  const [bankTouched, setBankTouched] = useState(false);
  const [gross, setGross] = useState(() =>
    row?.gross != null ? String(Number(row.gross).toFixed(2)) : "");
  const [adjIds, setAdjIds] = useState([]);
  // Whether the operator has ticked or unticked an adjustment themselves.
  // Until they do, the ticks follow the rule: this period's lines at this
  // company are ON, every other period's line is OFF.
  const [adjTouched, setAdjTouched] = useState(false);
  const [loanId, setLoanId] = useState("");
  const [loanAmount, setLoanAmount] = useState("");
  // Whether the operator has changed the loan selection themselves. Until they
  // do, the loan that get_period_loan_attachment says is due at this company
  // is preselected — skipping it is the deliberate act, not taking it.
  const [loanTouched, setLoanTouched] = useState(false);
  // Required when a loan attaches and the operator records no deduction. It
  // lands on the payment's notes, so the skip is on the record, not in memory.
  const [loanSkipReason, setLoanSkipReason] = useState("");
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
    queryKey: payoutKeys.adjustments(effectiveStaffId, llcId),
    queryFn: () => getUnappliedAdjustments(effectiveStaffId, llcId),
    enabled: !!effectiveStaffId && !!llcId,
  });
  const loanQ = useQuery({
    queryKey: payoutKeys.staffLoans(effectiveStaffId),
    queryFn: () => getStaffLoans(effectiveStaffId),
    enabled: !!effectiveStaffId,
  });
  // The worker's file: how they are normally paid, whether a paying-company
  // OVERRIDE is set, and the other names they go by at the bank. Read for
  // every worker, however the dialog was opened — the override and the aliases
  // are not on any row.
  const factsQ = useQuery({
    queryKey: ["payments-staff-facts", effectiveStaffId],
    queryFn: () => getStaffPayoutFacts(effectiveStaffId),
    enabled: !!effectiveStaffId,
    staleTime: 5 * 60 * 1000,
  });
  // Deposit into another person's account. Its own soft-failing read, so a
  // missing column can never take the facts query (and this dialog) down.
  const depositQ = useQuery({
    queryKey: ["staff-deposit-holder", effectiveStaffId],
    queryFn: () => getStaffDepositHolders(effectiveStaffId),
    enabled: !!effectiveStaffId,
    staleTime: 5 * 60 * 1000,
  });
  // Which loan installments fall due in this period and which company each
  // comes off — the SAME function payout_run_close records from, so what is
  // preselected here is what the close would take.
  const attachQ = useQuery({
    queryKey: payoutKeys.loanAttachments(periodStart, periodEnd),
    queryFn: () => getLoanAttachmentsForPeriod(periodStart, periodEnd),
    enabled: !!periodStart && !!periodEnd,
  });
  // The bank payee for this worker AT THIS COMPANY. Per worker per company:
  // the same person is active at one company and pending at the next.
  const enrolQ = useQuery({
    queryKey: ["payments-ach-enrolment", effectiveStaffId, llcId],
    queryFn: () => getAchEnrollment(effectiveStaffId, llcId),
    enabled: !!effectiveStaffId && !!llcId,
  });
  // Everyone who owes, or has paid, this worker for this period — so paying
  // one company never reads as settling the fortnight.
  const owedQ = useQuery({
    queryKey: payoutKeys.outstandingForStaff(effectiveStaffId),
    queryFn: () => getOutstandingPayouts({ staffId: effectiveStaffId }),
    enabled: !!effectiveStaffId && !!periodStart && !!periodEnd,
  });
  const periodPayQ = useQuery({
    queryKey: payoutKeys.paymentsForPeriod({ staffId: effectiveStaffId, periodStart, periodEnd }),
    queryFn: () => getPaymentsForStaffPeriod({ staffId: effectiveStaffId, periodStart, periodEnd }),
    enabled: !!effectiveStaffId && !!periodStart && !!periodEnd,
  });
  // The duplicate WARNING (never a block). A period legitimately goes out as
  // two checks; the database has no unique constraint here for that reason.
  const dupQ = useQuery({
    queryKey: payoutKeys.paymentsForPeriod({ staffId: effectiveStaffId, llcId, periodStart, periodEnd }),
    queryFn: () => getPaymentsForPeriod({
      staffId: effectiveStaffId, llcId, periodStart, periodEnd,
    }),
    enabled: !!effectiveStaffId && !!llcId && !!periodStart && !!periodEnd,
  });

  const llcLabelFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  const facts = factsQ.data || null;
  const workerName = lockedStaffName || facts?.name
    || (staffQ.data || []).find((x) => x.id === pickedStaffId)?.name || null;

  // Every non-closed loan, each with WHY it does or does not attach here.
  const loanView = useMemo(() => classifyLoansForPayment({
    loans: loanQ.data || [],
    attachments: attachQ.data || [],
    llcId, periodStart, periodEnd, llcLabelFor,
  }), [loanQ.data, attachQ.data, llcId, periodStart, periodEnd, llcLabelFor]);
  const attachedLoan = loanView.attached;
  const loanEntries = loanView.entries;
  const selectableLoans = loanEntries.filter((e) => e.state !== LOAN_STATE.PAUSED
    && e.state !== LOAN_STATE.ALREADY_TAKEN && e.state !== LOAN_STATE.BEFORE_FIRST_PERIOD);
  const selectedEntry = loanEntries.find((e) => e.loan.id === loanId) || null;
  const selectedLoan = selectedEntry?.loan || null;

  // This period's adjustments preselect; every other period's are offered
  // unchecked and say which period they belong to.
  const adjParts = useMemo(
    () => partitionAdjustments(adjQ.data || [], periodStart, periodEnd),
    [adjQ.data, periodStart, periodEnd],
  );

  const companies = useMemo(() => companiesForPeriod({
    outstanding: owedQ.data || [], payments: periodPayQ.data || [],
    staffId: effectiveStaffId, periodStart, periodEnd, currentLlcId: llcId,
  }), [owedQ.data, periodPayQ.data, effectiveStaffId, periodStart, periodEnd, llcId]);

  // The homes this period's days were at, for the override sentence.
  const homesThisPeriod = useMemo(() => homeList(
    (owedQ.data || [])
      .filter((r) => r.staff_id === effectiveStaffId && r.period_start === periodStart
        && r.period_end === periodEnd && r.llc_id === llcId)
      .map((r) => r.worked_at).join(", "),
  ), [owedQ.data, effectiveStaffId, periodStart, periodEnd, llcId]);
  const overrideText = overrideExplanation({
    workerName, overrideLlcId: facts?.payout_llc_override, llcLabelFor, homes: homesThisPeriod,
  });
  const deposit = depositHolderMap(depositQ.data || []).get(effectiveStaffId) || null;
  const depositText = deposit
    ? depositHolderExplanation({ workerName, holderName: deposit.holderName, last4: deposit.last4, note: deposit.note })
    : null;
  const overrideMismatch = facts?.payout_llc_override && llcId && llcId !== facts.payout_llc_override
    ? `This payment is from ${llcLabelFor(llcId)}, not the override company. Check before recording.`
    : null;

  const enrolment = enrolQ.data || null;
  const payee = method === "ach" && llcId && enrolQ.isFetched
    ? payeeNotice({ enrolment, workerName, akaNames: facts?.aka_names || [], companyName: llcLabelFor(llcId) })
    : null;
  // "Record it now" on the payee notice when no name is on file. Offered only
  // while an enrolment row exists to carry it; the refetch re-reads the notice
  // as match or different, so a transposed name is surfaced straight away.
  const recordPayeeName = enrolment
    ? async (name) => {
      await savePayeeNameAtBank({ staff_id: effectiveStaffId, llc_id: llcId, payee_name_at_bank: name });
      await queryClient.invalidateQueries({ queryKey: ["payments-ach-enrolment", effectiveStaffId, llcId] });
      queryClient.invalidateQueries({ queryKey: ["ach-enrollments"] });
      queryClient.invalidateQueries({ queryKey: ["staff-ach-enrollments", effectiveStaffId] });
      toast({ title: "Payee name recorded", description: `${llcLabelFor(llcId)} · ${name}` });
    }
    : null;

  // A bank account belonging to another company is refused by the RPC, so drop
  // the selection whenever the company changes rather than sending it and
  // failing on the round trip.
  useEffect(() => { setBankAccountId(""); setBankTouched(false); }, [llcId]);
  // THE DEFAULT: the company's only active account, preselected. Two accounts
  // means the operator picks; none means there is nothing to pick.
  const bankDefault = useMemo(() => defaultBankAccount(bankQ.data), [bankQ.data]);
  useEffect(() => {
    if (bankTouched) return;
    setBankAccountId(bankDefault.account?.id || "");
  }, [bankDefault.account?.id, bankTouched]);
  // Same for adjustments: the list is company-scoped, and a stale tick would be
  // an id the RPC rejects as belonging elsewhere. A change of company, worker
  // or period also hands the ticks back to the rule.
  useEffect(() => { setAdjIds([]); setAdjTouched(false); }, [llcId, effectiveStaffId, periodStart, periodEnd]);
  // THE RULE: this period's adjustments at this company are ticked; a line from
  // any other period is offered unticked and must be chosen on purpose. Torika
  // Cowa's 09/05–09/18 Lyft ride rode along on her 08/22–09/04 payment because
  // nothing said which fortnight it belonged to.
  useEffect(() => {
    if (adjTouched) return;
    setAdjIds(adjParts.defaultIds);
  }, [adjParts.defaultIds.join("|"), adjTouched]);

  // A change of company, worker or period hands the loan back to the rule.
  useEffect(() => { setLoanTouched(false); setLoanSkipReason(""); }, [llcId, effectiveStaffId, periodStart, periodEnd]);
  // THE RULE: the loan get_period_loan_attachment says is due at this company
  // is PRESELECTED, with its amount. Skipping it is the deliberate act. Four
  // active loans went undeducted for 08/22–09/04 because the field opened at
  // "No deduction" and remembering was the only safeguard.
  useEffect(() => {
    if (loanTouched) return;
    if (attachedLoan) {
      setLoanId(attachedLoan.loan.id);
      setLoanAmount(String(Number(attachedLoan.amount).toFixed(2)));
    } else {
      setLoanId("");
      setLoanAmount("");
    }
  }, [attachedLoan?.loan?.id, attachedLoan?.amount, loanTouched]);
  // Choosing a loan by hand defaults the amount to its installment, capped at
  // what is actually still owed — the last installment is usually smaller.
  useEffect(() => {
    if (!loanTouched) return;
    if (!selectedEntry) { setLoanAmount(""); return; }
    setLoanAmount(String(Number(selectedEntry.amount).toFixed(2)));
  }, [loanId, loanTouched]);

  // The method to preselect. The enrolment at the SELECTED company is the more
  // precise fact — an active payee there means the bank routes ACH from this
  // account — and the worker's file is the fallback. Applied only while the
  // operator has not chosen one themselves: a direct-deposit worker is
  // sometimes handed a check.
  const methodDefault = defaultLedgerMethod({
    enrolment: enrolQ.isFetched ? enrolment : null,
    staffMethod: facts?.payment_method || row?.payment_method,
  });
  useEffect(() => {
    if (methodTouched || !methodDefault.method) return;
    setMethod(methodDefault.method);
  }, [methodDefault.method, methodTouched]);

  // The payout day for this pay period (business day before a weekend or bank holiday).
  // Replaces "today", which gave one worker 12/14 and the rest 12/18 for the same payout.
  const payoutDayQ = useQuery({
    queryKey: ["payout-default-pay-date", periodStart, periodEnd],
    queryFn: () => getPayoutDefaultPayDate(periodStart, periodEnd),
    enabled: !!periodStart && !!periodEnd,
    staleTime: 5 * 60 * 1000,
  });
  const payoutDay = payoutDayQ.data?.found ? payoutDayQ.data : null;
  useEffect(() => {
    if (payDateTouched) return;
    setPayDate(payoutDay?.pay_date || todayLA());
  }, [payoutDay?.pay_date, payDateTouched]);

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
    // A check number is never auto-filled — it must be typed off the physical
    // check (see #1401: a suggested number was accepted unverified). For a
    // check, defaultPaymentReference already returns '' (see its header), but
    // this guard makes the rule explicit at the call site too.
    if (method === "check") return;
    setReference(suggestedReference);
  }, [suggestedReference, referenceTouched, method]);

  // The numeric forms of the two amount inputs. Declared HERE, above their
  // first reader, and not next to `net` further down: the check-verification
  // key and the duplicate-check memo below both read grossNum during render,
  // so a declaration after them is a temporal dead zone — the whole dialog
  // throws "Cannot access 'grossNum' before initialization" on every render.
  // That is the Payments outage (docs/PAYMENTS_TDZ_CRASH.md); keep every
  // reader of these two below this line.
  const grossNum = Number(gross) || 0;
  const loanNum = Number(loanAmount) || 0;

  // ── Physical-check verification (mirrors Check Register's Rule 2) ────────
  const isCheckMethod = method === "check";
  const [verified, setVerified] = useState(false);
  const verifyKey = checkVerifyKey({
    checkNumber: reference, payeeId: effectiveStaffId, amount: grossNum,
  });
  const prevVerifyKey = useRef(verifyKey);
  useEffect(() => {
    if (prevVerifyKey.current !== verifyKey) {
      prevVerifyKey.current = verifyKey;
      setVerified(false);
    }
  }, [verifyKey]);

  // ── Different-account duplicate warning (Rule 4) ──────────────────────────
  // Reference-scoped fetch (never the whole register); the pure filter is the
  // same one Check Register uses. Payee identity is not reliably comparable
  // from here (this dialog knows the worker, check_register knows a vendor_id
  // derived from Vendor.staff_id — see PR description), so this compares check
  // number + amount + a different bank account only.
  const checkRowsQ = useQuery({
    queryKey: ["check-register-by-number", reference],
    queryFn: () => getCheckRegisterRowsByNumber(reference),
    enabled: isCheckMethod && !!reference.trim(),
  });
  const differentAccountDupe = useMemo(() => {
    if (!isCheckMethod || !bankAccountId || !reference.trim() || !(grossNum > 0)) return null;
    return findDuplicateCheckDifferentAccount(checkRowsQ.data || [], {
      bankAccountId, checkNumber: reference, amount: grossNum, requirePayeeMatch: false,
    });
  }, [isCheckMethod, bankAccountId, reference, grossNum, checkRowsQ.data]);

  const adjTotal = useMemo(
    () => (adjQ.data || []).filter((a) => adjIds.includes(a.id)).reduce((s, a) => s + signedAmount(a), 0),
    [adjQ.data, adjIds],
  );
  const net = grossNum + adjTotal - loanNum;

  const cfg = methodConfig(method);
  const referenceMissing = cfg.referenceRequired && reference.trim().length === 0;
  // A loan is due here and nothing is being deducted: that is a skip, and a
  // skip needs its reason typed before Review is enabled.
  const skippingLoan = !!attachedLoan && loanNum <= 0;
  const skipReasonMissing = skippingLoan && loanSkipReason.trim().length === 0;
  const verifyMissing = isCheckMethod && !verified;
  const canSubmit = !!effectiveStaffId && !!llcId && !!method && !!payDate
    && !referenceMissing && !skipReasonMissing && !verifyMissing && grossNum >= 0 && net >= 0 && !busy;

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
    // The skip reason travels on the payment's notes — the only record of why
    // a due installment was not taken.
    notes: composeNotes(notes, skippingLoan ? loanSkipNote(loanSkipReason) : ""),
  });

  async function runDryRun() {
    setBusy(true); setError(null);
    try {
      const res = await recordM.mutateAsync({ ...args(), dryRun: true });
      if (res?.ok) setPreview(res); else setError(res?.error || "The payment could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function commit() {
    setBusy(true); setError(null);
    try {
      // mutateAsync resolves AFTER the hook's onSuccess has refetched every
      // who-is-owed query, so by the time this toast shows, the row it was
      // opened from has already gone from the list behind it.
      const res = await recordM.mutateAsync({ ...args(), dryRun: false });
      if (!res?.ok) { setError(res?.error || "The payment could not be recorded."); return; }
      toast({
        title: recordedTitle({ row, worker: res.worker, result: res }),
        description:
          `${money(res.net)} · ${res.llc_name} · ${cfg.label}${res.reference ? ` ${res.reference}` : ""}`
          + ` — ${res.timecards_marked} day${res.timecards_marked === 1 ? "" : "s"} settled`
          + `, ${res.adjustments_applied} adjustment${res.adjustments_applied === 1 ? "" : "s"} applied`
          + (res.loan_installment_id ? ", advance installment taken" : ""),
      });
      await onRecorded?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  const dupes = dupQ.data || [];
  // THE SECOND GUARD. How many days this payment would settle: the dry run's
  // own count once it has run (authoritative), else what the outstanding list
  // still shows for this worker, company and period (the estimate). An
  // existing payment that settled days plus a new one that would settle none
  // is Rupeni's shape — a re-entry, not a split — and the notice turns red.
  const wouldSettleDays = preview
    ? Number(preview.timecards_covered ?? preview.timecards_marked ?? 0)
    : outstandingDaysFor({
      outstanding: owedQ.data, fetched: owedQ.isFetched,
      staffId: effectiveStaffId, llcId, periodStart, periodEnd,
    });
  const dupNotice = duplicateNotice({ existing: dupes, wouldSettleDays });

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
              <dt className="text-muted-foreground">Advance deduction</dt>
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
                    ? `take a ${money(preview.loan_deduction)} advance installment`
                      + (selectedEntry?.isFinal && loanNum >= selectedEntry.balance ? " — the FINAL one; this closes the advance" : "")
                    : skippingLoan
                      ? `take no advance installment — skipped on purpose: ${loanSkipReason.trim()}`
                      : "take no advance installment"}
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

            {/* The duplicate notice again, now with the dry run's own count of
                what this would settle — the Record button is on this step. */}
            <DuplicateNotice notice={dupNotice} dupes={dupes} />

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
                      <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {/* DEFECT 4 — an override reads as an error unless it is
                    explained where it is seen. Read straight off staff. */}
                <div className="mt-1">
                  <OverrideNote text={overrideText} mismatch={overrideMismatch} />
                </div>
              </div>
            </div>

            {/* DEFECT 3 — two companies, two payments, two bank accounts. */}
            <CompaniesForPeriodBox
              summary={companies} workerName={workerName}
              periodStart={periodStart} periodEnd={periodEnd}
            />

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
                <Input type="date" value={payDate} onChange={(e) => { setPayDateTouched(true); setPayDate(e.target.value); }} />
                {payoutDay && !payDateTouched && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Payout day for this pay period
                    {payoutDay.moved_back ? ` (moved back from ${payoutDay.scheduled_pay_date}: ${payoutDay.why})` : ""}.
                  </p>
                )}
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
                {!methodTouched && methodDefault.source && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {methodDefault.source === "enrolment"
                      ? `ACH — the payee is active at ${llcLabelFor(llcId)}.`
                      : "From the worker's file."}
                  </p>
                )}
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
              <BankAccountField
                accounts={bankQ.data || []}
                value={bankAccountId}
                onChange={(id) => { setBankTouched(true); setBankAccountId(id); }}
                loading={!!llcId && bankQ.isLoading}
                emptyText={llcId
                  ? `No active bank account on ${llcLabelFor(llcId)}.`
                  : "Pick a company first."}
              />
            </div>

            {/* Whose account this worker's money is deposited into, when it
                is somebody else's — said BEFORE the payee box, which will
                otherwise read the holder's name as a different person. */}
            <DepositHolderNote text={depositText} />

            {/* DEFECT 5 — who the bank will actually pay, said before the
                money moves. Never the worker's name by assumption. */}
            <PayeeNoticeBox notice={payee} onRecordName={recordPayeeName} />

            {isCheckMethod && differentAccountDupe && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> Possible copy/paste error
                </div>
                <p className="mt-1">
                  Check #{reference.trim()} for {money(differentAccountDupe.amount)} already exists on a
                  different bank account. If this is the same check, double-check the bank account before
                  recording.
                </p>
              </div>
            )}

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
                applied has already been paid, and the RPC aborts on one.
                DEFECT 2 — this period's lines are ticked; any other period's
                line is offered unticked and names its own period, always. */}
            <div>
              <Label className="text-xs">Adjustments</Label>
              {!effectiveStaffId || !llcId ? (
                <p className="text-xs text-muted-foreground">Pick a worker and a company first.</p>
              ) : (adjQ.data || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nothing unapplied for this worker at this company.
                </p>
              ) : (
                <div className="max-h-48 space-y-2 overflow-y-auto rounded-md border border-border p-2">
                  {adjParts.thisPeriod.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        This period — applied unless you untick
                      </div>
                      {adjParts.thisPeriod.map((a) => (
                        <AdjustmentLine key={a.id} adj={a} periodStart={periodStart} periodEnd={periodEnd}
                          checked={adjIds.includes(a.id)}
                          onChange={(on) => {
                            setAdjTouched(true);
                            setAdjIds((prev) => (on ? [...prev, a.id] : prev.filter((x) => x !== a.id)));
                          }} />
                      ))}
                    </div>
                  )}
                  {adjParts.otherPeriods.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {periodStart && periodEnd ? "Other periods — not ticked; each says its period" : "Unapplied — pick what this payment settles"}
                      </div>
                      {adjParts.otherPeriods.map((a) => (
                        <AdjustmentLine key={a.id} adj={a} periodStart={periodStart} periodEnd={periodEnd}
                          checked={adjIds.includes(a.id)} other
                          onChange={(on) => {
                            setAdjTouched(true);
                            setAdjIds((prev) => (on ? [...prev, a.id] : prev.filter((x) => x !== a.id)));
                          }} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Loan. DEFECT 1 — the installment get_period_loan_attachment says
                is due at this company is PRESELECTED with its amount; taking it
                is the default and skipping it needs a typed reason. A loan that
                is deliberately NOT attaching says which rule skipped it. */}
            <div className="rounded-md border border-border p-3">
              <div className="flex items-center gap-1.5">
                <HandCoins className="h-3.5 w-3.5 text-muted-foreground" />
                <Label className="text-xs">Advance deduction</Label>
              </div>
              {!effectiveStaffId ? (
                <p className="mt-1 text-xs text-muted-foreground">Pick a worker first.</p>
              ) : loanQ.isLoading || (periodStart && periodEnd && attachQ.isLoading) ? (
                <p className="mt-1 text-xs text-muted-foreground">Checking for advances…</p>
              ) : loanEntries.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  No active advance for {workerName || "this worker"}.
                </p>
              ) : (
                <div className="mt-2 space-y-2">
                  {loanEntries.map((e) => {
                    const selectable = selectableLoans.includes(e);
                    const on = loanId === e.loan.id;
                    return (
                      <label
                        key={e.loan.id}
                        className={`flex items-start gap-2 rounded-md border p-2 text-sm ${
                          e.state === LOAN_STATE.ATTACHES
                            ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30"
                            : "border-border"
                        } ${selectable ? "cursor-pointer" : "opacity-80"}`}
                      >
                        <input
                          type="radio" name="loan-choice" className="mt-1"
                          checked={on} disabled={!selectable}
                          onChange={() => { setLoanTouched(true); setLoanId(e.loan.id); }}
                        />
                        <span className="flex-1">
                          <span className="font-medium">{e.loan.description || "Advance"}</span>
                          {" · "}{money(e.balance)} left
                          {e.loan.llc_id && <span className="text-muted-foreground"> · lent by {llcLabelFor(e.loan.llc_id)}</span>}
                          <span className={`block text-xs ${
                            e.state === LOAN_STATE.ATTACHES
                              ? (e.isFinal ? "font-semibold text-emerald-900 dark:text-emerald-200" : "text-emerald-900 dark:text-emerald-200")
                              : "text-muted-foreground"
                          }`}>
                            {e.state === LOAN_STATE.ATTACHES ? "Due on this payment. " : ""}{e.message}
                          </span>
                        </span>
                      </label>
                    );
                  })}

                  <label className={`flex items-start gap-2 rounded-md border p-2 text-sm ${
                    loanId === "" ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30" : "border-border"
                  } cursor-pointer`}>
                    <input
                      type="radio" name="loan-choice" className="mt-1"
                      checked={loanId === ""}
                      onChange={() => { setLoanTouched(true); setLoanId(""); setLoanAmount(""); }}
                    />
                    <span className="flex-1">
                      <span className="font-medium">No deduction on this payment</span>
                      {attachedLoan && (
                        <span className="block text-xs text-amber-900 dark:text-amber-200">
                          {money(attachedLoan.amount)} is due on this payment. Skipping it needs a reason,
                          which is written on the payment.
                        </span>
                      )}
                    </span>
                  </label>

                  {selectedLoan && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Advance amount</Label>
                        <Input
                          type="number" step="0.01" min="0" inputMode="decimal"
                          value={loanAmount}
                          onChange={(e) => { setLoanTouched(true); setLoanAmount(e.target.value); }}
                        />
                        {loanNum > Number(selectedLoan.balance_remaining) && (
                          <p className="mt-1 text-xs text-red-600">
                            More than the {money(selectedLoan.balance_remaining)} still owed.
                          </p>
                        )}
                        {selectedEntry && loanNum > 0 && loanNum >= selectedEntry.balance
                          && loanNum <= Number(selectedLoan.balance_remaining) && (
                          <p className="mt-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                            Final installment — this closes the advance.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {skippingLoan && (
                    <div>
                      <Label className="text-xs">
                        Why is the {money(attachedLoan.amount)} installment not being taken?
                        <span className="text-red-600"> *</span>
                      </Label>
                      <Textarea
                        rows={2}
                        value={loanSkipReason}
                        onChange={(e) => setLoanSkipReason(e.target.value)}
                        placeholder="e.g. Paid in cash on 9/6 — record it on the Advances screen"
                      />
                      {skipReasonMissing && (
                        <p className="mt-1 text-xs text-red-600">
                          A skipped installment needs its reason before this can be reviewed.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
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
                  {loanNum > 0 ? ` − ${money(loanNum)} advance` : ""}
                </span>
                <span className="text-xl font-semibold tabular-nums">{money(net)}</span>
              </div>
              {net < 0 && (
                <p className="mt-1 text-xs text-red-600">
                  Net is negative. A payment cannot be negative — reduce the advance deduction or split
                  it across pay periods.
                </p>
              )}
            </div>

            {isCheckMethod && (
              <label className="flex items-start gap-2 text-sm cursor-pointer rounded-md border border-border p-3 bg-muted/20">
                <Checkbox checked={verified} onCheckedChange={(v) => setVerified(v === true)} className="mt-0.5" />
                <span>
                  I have verified the check number, payee, and amount against the physical check.
                </span>
              </label>
            )}

            {/* DUPLICATE WARNING — a warning, never a block. Red when the
                existing payment settled the days and this one would settle
                none; amber for the ordinary split-payout case. */}
            <DuplicateNotice notice={dupNotice} dupes={dupes} />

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
 *
 * It also says, in place, the three things the ledger form says: the override
 * behind the paying company, who the bank payee is at THIS company (and
 * whether that is the worker), and whether another company owes this worker
 * for the same period — see PaymentContextNotes.jsx.
 */
function PayoutRunEntryPayment({ payoutRun, entry, openDays, onClose, onRecorded }) {
  const { toast } = useToast();
  // The write. Its onSuccess refreshes every who-is-owed screen by prefix.
  const markM = useMarkPayoutRunPaid();
  const queryClient = useQueryClient();
  const [method, setMethod] = useState(() => defaultMethodForEntry(entry) || "");
  const [methodTouched, setMethodTouched] = useState(false);
  const [paidDate, setPaidDate] = useState(() => todayLA());
  const [reference, setReference] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("sent");
  // entry.bank_account_id is already payout_default_bank_account()'s answer for
  // the entry's company — the one account when there is one — resolved in
  // get_payout_run_entries. It is the starting value; the effect below keeps
  // the field on the default until the operator chooses, never after.
  const [bankAccountId, setBankAccountId] = useState(() => entry?.bank_account_id || "");
  const [bankTouched, setBankTouched] = useState(false);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  // The same three facts the ledger form says in place: the override behind
  // the paying company, who the bank payee is at THIS company, and whether
  // another company owes this worker for the same period.
  const staffId = entry?.staff_id || null;
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  const llcLabelFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  const factsQ = useQuery({
    queryKey: ["payments-staff-facts", staffId],
    queryFn: () => getStaffPayoutFacts(staffId),
    enabled: !!staffId, staleTime: 5 * 60 * 1000,
  });
  const depositQ = useQuery({
    queryKey: ["staff-deposit-holder", staffId],
    queryFn: () => getStaffDepositHolders(staffId),
    enabled: !!staffId, staleTime: 5 * 60 * 1000,
  });
  const enrolQ = useQuery({
    queryKey: ["payments-ach-enrolment", staffId, payoutRun?.llcId],
    queryFn: () => getAchEnrollment(staffId, payoutRun.llcId),
    enabled: !!staffId && !!payoutRun?.llcId,
  });
  const owedQ = useQuery({
    queryKey: payoutKeys.outstandingForStaff(staffId),
    queryFn: () => getOutstandingPayouts({ staffId }),
    enabled: !!staffId,
  });
  const periodPayQ = useQuery({
    queryKey: payoutKeys.paymentsForPeriod({
      staffId, periodStart: payoutRun?.periodStart, periodEnd: payoutRun?.periodEnd,
    }),
    queryFn: () => getPaymentsForStaffPeriod({
      staffId, periodStart: payoutRun.periodStart, periodEnd: payoutRun.periodEnd,
    }),
    enabled: !!staffId && !!payoutRun?.periodStart,
  });
  const facts = factsQ.data || null;
  const enrolment = enrolQ.data || null;
  // The parent already resolved the company's display name; the dba-aware
  // namer is used for the override sentence, not to replace it.
  const companyName = payoutRun?.companyName || llcLabelFor(payoutRun?.llcId);
  const overrideText = overrideExplanation({
    workerName: entry?.staff_name, overrideLlcId: facts?.payout_llc_override, llcLabelFor,
    homes: entry?.facility_name || [],
  });
  const deposit = depositHolderMap(depositQ.data || []).get(staffId) || null;
  const depositText = deposit
    ? depositHolderExplanation({
      workerName: entry?.staff_name, holderName: deposit.holderName, last4: deposit.last4, note: deposit.note,
    })
    : null;
  const companies = useMemo(() => companiesForPeriod({
    outstanding: owedQ.data || [], payments: periodPayQ.data || [],
    staffId, periodStart: payoutRun?.periodStart, periodEnd: payoutRun?.periodEnd,
    currentLlcId: payoutRun?.llcId,
  }), [owedQ.data, periodPayQ.data, staffId, payoutRun?.periodStart, payoutRun?.periodEnd, payoutRun?.llcId]);
  const payee = method === "direct_deposit" && enrolQ.isFetched
    ? payeeNotice({ enrolment, workerName: entry?.staff_name, akaNames: facts?.aka_names || [], companyName })
    : null;
  // Same inline capture as the ledger form — see recordPayeeName there.
  const recordPayeeName = enrolment
    ? async (name) => {
      await savePayeeNameAtBank({ staff_id: staffId, llc_id: payoutRun.llcId, payee_name_at_bank: name });
      await queryClient.invalidateQueries({ queryKey: ["payments-ach-enrolment", staffId, payoutRun.llcId] });
      queryClient.invalidateQueries({ queryKey: ["ach-enrollments"] });
      queryClient.invalidateQueries({ queryKey: ["staff-ach-enrollments", staffId] });
      toast({ title: "Payee name recorded", description: `${companyName} · ${name}` });
    }
    : null;

  // The method to preselect: an ACTIVE enrolment at this run's company wins,
  // then the run's own default (the worker's file). Only until the operator
  // chooses one themselves.
  const methodDefault = defaultPayoutRunMethod({
    enrolment: enrolQ.isFetched ? enrolment : null,
    entryMethod: defaultMethodForEntry(entry),
  });
  useEffect(() => {
    if (methodTouched || !methodDefault.method) return;
    setMethod(methodDefault.method);
  }, [methodDefault.method, methodTouched]);

  const cfg = payoutMethodConfig(method);
  const referenceMissing = cfg.referenceRequired && reference.trim().length === 0;
  const warnings = useMemo(() => entryWarnings(entry), [entry]);

  // ── Physical-check verification (mirrors ContractorPaymentForm above) ────
  const isCheckMethod = method === "live_check";
  const [verified, setVerified] = useState(false);
  const verifyKey = checkVerifyKey({
    checkNumber: reference, payeeId: entry?.staff_id, amount: entry?.net_disbursement,
  });
  const prevVerifyKey = useRef(verifyKey);
  useEffect(() => {
    if (prevVerifyKey.current !== verifyKey) {
      prevVerifyKey.current = verifyKey;
      setVerified(false);
    }
  }, [verifyKey]);
  const verifyMissing = isCheckMethod && !verified;

  // ── Different-account duplicate warning (Rule 4) ──────────────────────────
  const checkRowsQ = useQuery({
    queryKey: ["check-register-by-number", reference],
    queryFn: () => getCheckRegisterRowsByNumber(reference),
    enabled: isCheckMethod && !!reference.trim(),
  });
  const differentAccountDupe = useMemo(() => {
    if (!isCheckMethod || !bankAccountId || !reference.trim() || !(Number(entry?.net_disbursement) > 0)) return null;
    return findDuplicateCheckDifferentAccount(checkRowsQ.data || [], {
      bankAccountId, checkNumber: reference, amount: entry?.net_disbursement, requirePayeeMatch: false,
    });
  }, [isCheckMethod, bankAccountId, reference, entry?.net_disbursement, checkRowsQ.data]);
  const accounts = useMemo(
    () => (Array.isArray(entry?.bank_accounts) ? entry.bank_accounts : []),
    [entry],
  );
  const bankDefault = useMemo(() => defaultBankAccount(accounts), [accounts]);
  useEffect(() => {
    if (bankTouched) return;
    setBankAccountId(bankDefault.account?.id || entry?.bank_account_id || "");
  }, [bankDefault.account?.id, entry?.bank_account_id, bankTouched]);
  const open = Number(openDays?.n) > 0 ? openDays : null;
  const openDateList = (open?.dates || []).map(fmtDate).join(", ");

  const canReview = !!method && !!paidDate && !referenceMissing && !verifyMissing && !busy;
  const canRecord = canReview && (!open || acknowledged);

  async function commit() {
    setBusy(true);
    setError(null);
    try {
      // Resolves after the hook's onSuccess has refetched every who-is-owed
      // query: the run's table, the preview and the Outstanding tab already
      // show this worker as paid when the toast appears.
      const res = await markM.mutateAsync({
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
        title: `Recorded. ${entry.staff_name} has been removed from the to-pay list.`,
        description:
          `${money(entry.net_disbursement)} · ${payoutRun.companyName} · ${cfg.referenceLabel}`
          + `${reference.trim() ? ` ${reference.trim()}` : ""}`
          + ` — this row now shows as paid; ${res?.timecards_settled ?? 0} time report day(s) settled`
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
          {overrideText && (
            <div className="mt-2">
              <OverrideNote text={overrideText} />
            </div>
          )}
          {depositText && (
            <div className="mt-2">
              <DepositHolderNote text={depositText} />
            </div>
          )}
        </div>

        <div className="mt-3">
          <CompaniesForPeriodBox
            summary={companies} workerName={entry?.staff_name}
            periodStart={payoutRun.periodStart} periodEnd={payoutRun.periodEnd}
          />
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

            {payee && payee.tone !== "quiet" && <PayeeNoticeBox notice={payee} />}
            {payee && payee.tone !== "quiet" && <DepositHolderNote text={depositText} />}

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
                <Select value={method} onValueChange={(v) => { setMethodTouched(true); setMethod(v); }}>
                  <SelectTrigger><SelectValue placeholder="Choose a method" /></SelectTrigger>
                  <SelectContent>
                    {PAYOUT_METHODS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">
                  {!methodTouched && methodDefault.source === "enrolment"
                    ? `Direct deposit — the payee is active at ${companyName}.`
                    : "Defaults from the worker's file; override it when the money went out another way."}
                </p>
              </div>
              <div>
                <Label className="text-xs">Date paid</Label>
                <Input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
              </div>
            </div>

            <PayeeNoticeBox notice={payee} onRecordName={recordPayeeName} />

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

            <BankAccountField
              accounts={accounts}
              value={bankAccountId}
              onChange={(id) => { setBankTouched(true); setBankAccountId(id); }}
              emptyText={`No active bank account on ${payoutRun.companyName}.`}
            />

            {isCheckMethod && differentAccountDupe && (
              <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> Possible copy/paste error
                </div>
                <p className="mt-1">
                  Check #{reference.trim()} for {money(differentAccountDupe.amount)} already exists on a
                  different bank account. If this is the same check, double-check the bank account before
                  recording.
                </p>
              </div>
            )}

            <div>
              <Label className="text-xs">Note (optional)</Label>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
            </div>

            {isCheckMethod && (
              <label className="flex items-start gap-2 text-sm cursor-pointer rounded-md border border-border p-3 bg-muted/20">
                <Checkbox checked={verified} onCheckedChange={(v) => setVerified(v === true)} className="mt-0.5" />
                <span>
                  I have verified the check number, payee, and amount against the physical check.
                </span>
              </label>
            )}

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
