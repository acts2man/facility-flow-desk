import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Loader2, AlertTriangle, Lock, Banknote, Archive, Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import MarkPaidDialog from "@/components/payroll/MarkPaidDialog";
import VoidPaymentDialog from "@/components/payroll/VoidPaymentDialog";
import DiscardDraftRunDialog from "@/components/payroll/DiscardDraftRunDialog";
import RecordPaymentDialog from "@/components/payments/RecordPaymentDialog";
import DayConfirmationSummary from "@/components/payroll/DayConfirmationSummary";
import { payoutKeys, invalidatePayoutQueries } from "@/lib/payoutQueries";
import { getStaffOverrides, getStaffDepositHolders, getLlcs } from "@/lib/paymentsData";
import {
  overrideMap, overrideExplanation, llcNamer, homeList, depositHolderMap, depositHolderExplanation,
} from "@/lib/paymentDecisions";
import { OverrideNote, DepositHolderNote, DepositHolderBadge } from "@/components/payments/PaymentContextNotes";
import { getPayoutPreview } from "@/lib/schedulingData";
import {
  getPayoutRuns, getPayoutRunEntries, openPayoutRun, approvePayoutRun, closePayoutRun,
} from "@/lib/payoutRunsData";
import {
  payoutRunStateLabel, isRunStarted, canRecordPayments, isAwaitingPayment,
  splitEntriesForPayment, paymentMethodLabel, defaultMethodForEntry,
} from "@/lib/payoutRunState";
import {
  canVoid, isVoided, entryWarnings, canMarkPaid,
  runDayShortfall, openDaysByEntry, isBulkSelectable,
} from "@/lib/payoutRun";
import {
  dayConfirmationTotals, payoutBlockReason, isReportOnlyRow,
} from "@/lib/payoutDayConfirmation";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// A calendar date, formatted from the string Postgres sent. Never parsed into a
// Date: `new Date('2026-08-24')` is UTC midnight, which renders as the 23rd in
// Pacific time, and these dates are the whole point of the tooltip.
const fmtDay = (iso) => {
  if (!iso) return "—";
  const [, m, d] = String(iso).split("-");
  return m && d ? `${Number(m)}/${Number(d)}` : String(iso);
};

// Mirrors the Payout Preview badges: 'schedule' means NO time report stands
// behind the day, so it is a projection rather than a confirmed amount.
const DAY_SOURCE_META = {
  timecard: { label: "Confirmed", cls: "bg-green-100 text-green-800 border-green-300 dark:bg-green-950 dark:text-green-300" },
  schedule: { label: "Projected", cls: "bg-amber-100 text-amber-800 border-amber-400 dark:bg-amber-950 dark:text-amber-300" },
  mixed: { label: "Mixed", cls: "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300" },
};

const PAYMENT_STATUS_TONE = {
  pending: "bg-muted text-muted-foreground border-border",
  sent: "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950 dark:text-blue-300",
  cleared: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300",
  returned: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950 dark:text-red-300",
  voided: "bg-slate-200 text-slate-700 border-slate-400 dark:bg-slate-800 dark:text-slate-300",
};

/**
 * One payout run: the workers on it, and the single action the run's state
 * allows next.
 *
 * Before the run exists this shows the DRAFT — straight from
 * get_period_payout_preview, filtered to this company, with day_source on every
 * row. Once the run is built the table switches to the run's own locked lines,
 * because those are what will actually be paid.
 */
export default function PayoutRunDetail({ period, llcId, llcLabelFor = (x) => x, onBack }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState([]);      // entry ids ticked for payment
  const [payDialog, setPayDialog] = useState(null);   // { entries, presetMethod } — the BULK dialog
  const [rowPayDialog, setRowPayDialog] = useState(null); // one entry, its own payment
  const [voidDialog, setVoidDialog] = useState(null); // { row, mode: 'void' | 'reissue' }
  const [discardDialog, setDiscardDialog] = useState(false);

  const periodKey = [period?.period_start, period?.period_end];

  const runsQ = useQuery({
    queryKey: payoutKeys.runs(...periodKey),
    queryFn: () => getPayoutRuns(period.period_start, period.period_end),
    enabled: !!period?.period_start,
  });
  const run = useMemo(
    () => (runsQ.data || []).find((r) => r.llc_id === llcId) || null,
    [runsQ.data, llcId],
  );
  const status = run?.status || null;
  const started = isRunStarted(status);

  // The draft table. Also the source of the day-confirmation counts at ANY
  // state, since the run's own entries don't carry day_source.
  const previewQ = useQuery({
    queryKey: payoutKeys.preview(...periodKey),
    queryFn: () => getPayoutPreview(period.period_start, period.period_end),
    enabled: !!period?.period_start,
  });
  const previewRows = useMemo(
    () => (previewQ.data || []).filter((r) => r.paying_llc === llcId),
    [previewQ.data, llcId],
  );

  const entriesQ = useQuery({
    queryKey: payoutKeys.runEntries(run?.batch_id),
    queryFn: () => getPayoutRunEntries(run.batch_id),
    enabled: !!run?.batch_id,
  });
  const entries = useMemo(() => entriesQ.data || [], [entriesQ.data]);

  // DEFECT 4 — who carries a paying-company override, from staff directly.
  const overridesQ = useQuery({ queryKey: ["staff-overrides"], queryFn: getStaffOverrides, staleTime: 5 * 60 * 1000 });
  const overrides = useMemo(() => overrideMap(overridesQ.data || []), [overridesQ.data]);
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  const llcNameFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  // Deposit into another person's account — whose bank account the money goes to.
  const depositQ = useQuery({ queryKey: ["staff-deposit-holders"], queryFn: () => getStaffDepositHolders(), staleTime: 5 * 60 * 1000 });
  const depositHolders = useMemo(() => depositHolderMap(depositQ.data || []), [depositQ.data]);
  // DEFECT 3 — the OTHER companies with days for each worker this period. The
  // unfiltered preview has every company; this run has one of them.
  //
  // A REPORT-ONLY row is excluded alongside a supplemental one — the zero-money
  // rows this branch adds for a worker whose whole period at a company is
  // unapproved reports. "Also owed by X (0 days)" would name a company that
  // owes nothing and inflate the payment count.
  const otherCompaniesByStaff = useMemo(() => {
    const m = new Map();
    (previewQ.data || []).forEach((r) => {
      if (r.supplemental || isReportOnlyRow(r) || r.paying_llc === llcId) return;
      const id = r.out_staff_id || r.staff_id;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push({ llc: r.paying_llc, days: Number(r.days) || 0 });
    });
    return m;
  }, [previewQ.data, llcId]);
  const contextFor = (staffId, workerName, home) => ({
    overrideText: overrides.get(staffId) && overrides.get(staffId) === llcId
      ? overrideExplanation({ workerName, overrideLlcId: overrides.get(staffId), llcLabelFor: llcNameFor, homes: homeList(home) })
      : null,
    others: otherCompaniesByStaff.get(staffId) || [],
    deposit: depositHolders.get(staffId) || null,
    depositText: (() => {
      const d = depositHolders.get(staffId);
      return d ? depositHolderExplanation({ workerName, holderName: d.holderName, last4: d.last4, note: d.note }) : null;
    })(),
  });

  const { awaiting, directDeposit } = useMemo(() => splitEntriesForPayment(entries), [entries]);

  // ── WHAT THE DRAFT LEFT OUT ────────────────────────────────────────────────
  // The run pays approved days; the preview counted scheduled ones too. Both
  // numbers are read straight off get_period_payout_preview's open_days /
  // open_dates — nothing here recomputes what is open.
  const shortfall = useMemo(
    () => runDayShortfall(entries, previewRows),
    [entries, previewRows],
  );
  const openByEntry = useMemo(
    () => openDaysByEntry(entries, previewRows),
    [entries, previewRows],
  );

  // Only entries the operator could legitimately tick. A worker with open days
  // is deliberately absent from this — see isBulkSelectable.
  const bulkable = useMemo(
    () => awaiting.filter((e) => isBulkSelectable(e, openByEntry[e.entry_id])),
    [awaiting, openByEntry],
  );
  const bulkableDirectDeposit = useMemo(
    () => bulkable.filter((e) => directDeposit.some((d) => d.entry_id === e.entry_id)),
    [bulkable, directDeposit],
  );
  // A tick that stopped being legal — the row got paid in another tab, or its
  // worker picked up an open day — must not survive into a payment.
  const selectedEntries = useMemo(
    () => bulkable.filter((e) => selected.includes(e.entry_id)),
    [bulkable, selected],
  );

  // The day-confirmation counts for THIS company, read straight off the preview
  // rows. Same helper the Payout Preview screen uses, so the two screens cannot
  // report the same period differently.
  const dayTotals = useMemo(() => dayConfirmationTotals(previewRows), [previewRows]);
  // Non-null ONLY when app_config.payout_require_approved_timecard is on AND
  // this company has scheduled days with no signed report. With the flag off it
  // is always null and the run behaves exactly as it does today.
  const blockReason = useMemo(() => payoutBlockReason(dayTotals), [dayTotals]);

  const companyName = llcLabelFor(llcId) || run?.llc_name || llcId;

  // For the run's OTHER actions (open, approve, close, discard, void). The
  // two payment writes refresh the same root from their own onSuccess —
  // src/hooks/usePayoutMutations.js — so their dialogs do not call this.
  const refresh = () => invalidatePayoutQueries(qc);

  // Every action funnels through here so a database refusal — the state machine
  // saying no, or a caller without finance access — always reaches the operator
  // verbatim rather than failing silently.
  const runAction = async (fn, successTitle, describe) => {
    setBusy(true);
    try {
      const result = await fn();
      await refresh();
      toast({ title: successTitle, description: describe ? describe(result) : undefined });
      return result;
    } catch (err) {
      toast({
        title: "Couldn't complete that step",
        description: err?.message || String(err),
        variant: "destructive",
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleBuild = () =>
    runAction(
      () => openPayoutRun({ periodStart: period.period_start, periodEnd: period.period_end, llcId }),
      `Draft run built for ${companyName}`,
      (r) => `${r?.entry_count ?? 0} workers · ${money(r?.total_net)}`,
    );

  const handleApprove = () =>
    runAction(
      () => approvePayoutRun(run.batch_id),
      `Amounts approved for ${companyName}`,
      () => "The run is locked. Payments can now be recorded.",
    );

  const handleClose = () =>
    runAction(
      () => closePayoutRun(run.batch_id),
      `${companyName} payout run closed`,
      (r) =>
        [
          `${r?.adjustments_applied ?? 0} adjustment(s) marked applied`,
          `${r?.loan_installments_recorded ?? 0} advance installment(s) recorded`,
          r?.pay_period_closed ? "pay period closed" : "pay period still open — other companies have runs in flight",
        ].join(" · "),
    );

  const toggle = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  if (!period?.period_start) return null;

  const loading = runsQ.isLoading || previewQ.isLoading || (!!run?.batch_id && entriesQ.isLoading);

  return (
    <TooltipProvider delayDuration={150}>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="mr-1 h-4 w-4" /> All companies
        </Button>
        <h2 className="text-lg font-semibold">{companyName}</h2>
        <Badge variant="outline">{payoutRunStateLabel(status)}</Badge>
        <span className="text-sm text-muted-foreground">
          {period.period_start} – {period.period_end}
        </span>
      </div>

      {/* Total days, signed and approved, unconfirmed, awaiting approval — and
          the offending days named, worker by home by date. Whether any of it
          BLOCKS is the flag's business, not this component's: with the flag off
          these are counts and the run proceeds exactly as it always has. */}
      <DayConfirmationSummary rows={previewRows} />

      {/* What was already reported here, kept: these are about the RUN rather
          than the period's days, and neither one blocks. */}
      {(started && shortfall.totalMissing > 0) || Number(run?.llc_unassigned_rows) > 0 ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-muted/40 p-3 text-sm">
          {/* §2 — the days the build dropped. Correct to drop them; not correct
              to drop them silently. An operator seeing 1 day for somebody who
              worked 4 has no way to tell whether the schedule, the rate, or the
              approval queue is what is wrong. */}
          {started && shortfall.totalMissing > 0 && (
            <span className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              {shortfall.totalMissing} day{shortfall.totalMissing === 1 ? "" : "s"} excluded from this
              run — no signed timesheet yet.
              {shortfall.absentWorkers.length > 0 && (
                <span className="font-normal">
                  {" "}({shortfall.absentWorkers.map((w) => w.worker).join(", ")}{" "}
                  {shortfall.absentWorkers.length === 1 ? "has" : "have"} no line on this run at all.)
                </span>
              )}
            </span>
          )}
          {Number(run?.llc_unassigned_rows) > 0 && (
            <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              {run.llc_unassigned_rows} row{Number(run.llc_unassigned_rows) === 1 ? "" : "s"} carrying an adjustment or advance
              with no company set — lending company not set
            </span>
          )}
        </div>
      ) : null}

      {/* ── The single next action for this state ───────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Starting the run is what the flag gates. Blocked ONLY when
            app_config.payout_require_approved_timecard is on and this company
            has scheduled days with no signed time report; the reason is stated
            in full above the button, never left as a dead control the operator
            has to guess at. A run already in flight is not retro-blocked — it
            is built from approved timecards either way. */}
        {!started && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button onClick={handleBuild} disabled={busy || !!blockReason}>
                  {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Build draft run for {companyName}
                </Button>
              </span>
            </TooltipTrigger>
            {blockReason && <TooltipContent className="max-w-sm">{blockReason}</TooltipContent>}
          </Tooltip>
        )}
        {status === "draft" && (
          <>
            <Button onClick={handleApprove} disabled={busy}>
              <Lock className="mr-2 h-4 w-4" /> Approve amounts
            </Button>
            {/* §4 — the undo a draft never had. Offered on a DRAFT and nowhere
                else: an approved, paid or closed run unwinds one payment at a
                time through the void path, which knows how to reverse a ledger
                row. This does not, and must not pretend to. */}
            <Button variant="outline" onClick={() => setDiscardDialog(true)} disabled={busy}>
              <Trash2 className="mr-2 h-4 w-4" /> Discard draft
            </Button>
          </>
        )}
        {/* §3 — the bulk action is OPT-IN. There is no longer a button that
            pays a whole company in one click with nothing ticked: that is how
            somebody approves twelve payments having made eight in the bank.
            "Select direct deposit" TICKS BOXES; it does not pay anyone. */}
        {canRecordPayments(status) && (
          <>
            <Button
              variant="outline"
              onClick={() => setSelected(bulkableDirectDeposit.map((e) => e.entry_id))}
              disabled={busy || bulkableDirectDeposit.length === 0}
            >
              <Banknote className="mr-2 h-4 w-4" />
              Select {bulkableDirectDeposit.length} direct-deposit worker
              {bulkableDirectDeposit.length === 1 ? "" : "s"}
            </Button>
            <Button
              onClick={() => setPayDialog({
                entries: selectedEntries,
                // Preselect the method only when the whole selection agrees on
                // one. A mixed selection leaves it blank rather than guessing,
                // because guessing is what puts a live check in an ACH batch.
                presetMethod: selectedEntries.length > 1
                  && selectedEntries.every((e) =>
                    defaultMethodForEntry(e) === defaultMethodForEntry(selectedEntries[0]))
                  ? defaultMethodForEntry(selectedEntries[0])
                  : undefined,
              })}
              disabled={busy || selectedEntries.length === 0}
            >
              Record payment for {selectedEntries.length} selected
            </Button>
            {selected.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelected([])} disabled={busy}>
                Clear selection
              </Button>
            )}
          </>
        )}
        {status === "paid" && (
          <Button variant="default" onClick={handleClose} disabled={busy}>
            <Archive className="mr-2 h-4 w-4" /> Close this run
          </Button>
        )}
        {status === "closed" && (
          <span className="text-sm text-muted-foreground">
            This run is closed. Nothing further can be recorded against it.
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading run…
        </div>
      ) : started ? (
        <RunEntriesTable
          contextFor={contextFor}
          llcLabelFor={llcLabelFor}
          entries={entries}
          selected={selected}
          onToggle={toggle}
          selectable={canRecordPayments(status)}
          shortfallByEntry={shortfall.byEntry}
          openByEntry={openByEntry}
          onPayRow={(row) => setRowPayDialog(row)}
          // A closed run is settled: nothing is voided or reissued out of it.
          canUnwind={status !== "closed"}
          onVoid={(row) => setVoidDialog({ row, mode: "void" })}
          onReissue={(row) => setVoidDialog({ row, mode: "reissue" })}
        />
      ) : (
        <DraftTable rows={previewRows} />
      )}

      {discardDialog && run?.batch_id && (
        <DiscardDraftRunDialog
          batchId={run.batch_id}
          companyName={companyName}
          onClose={() => setDiscardDialog(false)}
          onDiscarded={async () => {
            setDiscardDialog(false);
            setSelected([]);
            await refresh();
            // The run no longer exists, so there is nothing left on this screen
            // to look at. Back to the company list, where it can be rebuilt.
            onBack?.();
          }}
        />
      )}

      {/* §3 — one worker, their own payment, the same dialog /payments uses. */}
      {rowPayDialog && run?.batch_id && (
        <RecordPaymentDialog
          key={rowPayDialog.entry_id}
          payoutRun={{
            batchId: run.batch_id,
            companyName,
            llcId,
            periodStart: period.period_start,
            periodEnd: period.period_end,
          }}
          entry={rowPayDialog}
          openDays={openByEntry[rowPayDialog.entry_id] || null}
          onClose={() => setRowPayDialog(null)}
          // Already refetched by the mutation's onSuccess; only local UI state
          // is left to clear.
          onRecorded={() => {
            setRowPayDialog(null);
            setSelected((prev) => prev.filter((x) => x !== rowPayDialog.entry_id));
          }}
        />
      )}

      {voidDialog && (
        <VoidPaymentDialog
          row={voidDialog.row}
          mode={voidDialog.mode}
          companyName={companyName}
          onClose={() => setVoidDialog(null)}
          onDone={async () => { setVoidDialog(null); await refresh(); }}
        />
      )}

      {payDialog && (
        <MarkPaidDialog
          batchId={run.batch_id}
          companyName={companyName}
          entries={payDialog.entries}
          presetMethod={payDialog.presetMethod}
          onClose={() => setPayDialog(null)}
          // Already refetched by the mutation's onSuccess; only local UI state
          // is left to clear.
          onRecorded={() => {
            setPayDialog(null);
            setSelected([]);
          }}
        />
      )}
    </div>
    </TooltipProvider>
  );
}

/** "9/8" — the day an adjustment is FOR, compact enough to sit inside a line. */
const fmtAdjDay = (iso) => {
  if (!iso) return "";
  const [, m, d] = String(iso).split("-");
  return m ? `${Number(m)}/${Number(d)}` : String(iso);
};

const signedAdj = (v) =>
  `${Number(v) < 0 ? "−" : "+"}${money(Math.abs(Number(v) || 0))}`;

/**
 * An adjustments figure with the adjustments behind it on hover.
 *
 * "−$26.96" against a fortnight names no ride and no day, so nobody can check
 * it. service_date is the half that makes the line checkable; it is null on
 * every row written before the column existed and simply prints nothing.
 */
function AdjustmentLines({ lines, total }) {
  const list = Array.isArray(lines) ? lines : [];
  const text = money(total);
  if (!list.length) return <span>{text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help underline decoration-dotted underline-offset-2">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        <p className="font-semibold">{list.length} adjustment{list.length === 1 ? "" : "s"}</p>
        <ul className="mt-1 space-y-0.5">
          {list.map((a) => (
            <li key={a.id} className="flex gap-1.5">
              <span className="tabular-nums font-medium">{signedAdj(a.amount)}</span>
              {a.service_date && <span className="tabular-nums">{fmtAdjDay(a.service_date)}</span>}
              <span>{a.description}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The DRAFT view — get_period_payout_preview, filtered to this company.
 *
 * SUPPLEMENTAL rows are shown but kept OUT of the draft total. They are
 * unapplied adjustments from an earlier period, or for somebody with no days
 * this period: generate_disbursement_batch builds lines from days worked and
 * folds adjustments onto an anchor entry, so a worker with no days has no
 * anchor and this run will not pay them. Adding that money to a figure labelled
 * "Draft total" would promise a payment the run does not make. It is subtotalled
 * separately and paid from the Payments screen as its own transaction.
 */
function DraftTable({ rows }) {
  const carried = rows.filter((r) => !r.supplemental);
  const supplemental = rows.filter((r) => r.supplemental);
  const totals = carried.reduce(
    (a, r) => {
      a.gross += Number(r.gross) || 0;
      a.loan += Number(r.loan_deduction) || 0;
      a.adj += Number(r.adjustments) || 0;
      a.net += Number(r.net_payout) || 0;
      return a;
    },
    { gross: 0, loan: 0, adj: 0, net: 0 },
  );
  const supplementalTotal = supplemental.reduce((a, r) => a + (Number(r.net_payout) || 0), 0);

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-muted/60 text-left">
            <th className="p-2">Worker</th>
            <th className="p-2">Worked at</th>
            <th className="p-2 text-right">Days</th>
            <th className="p-2">Source</th>
            <th className="p-2 text-right">Rate</th>
            <th className="p-2 text-right">Gross</th>
            <th className="p-2 text-right">Advance</th>
            <th className="p-2 text-right">Adjustments</th>
            <th className="p-2 text-right">Net</th>
          </tr>
        </thead>
        <tbody>
          {carried.map((r, i) => {
            const meta = DAY_SOURCE_META[r.day_source] || DAY_SOURCE_META.schedule;
            return (
              <tr key={`${r.out_staff_id}-${i}`} className={`border-t border-border ${r.rate_missing ? "bg-red-50 text-red-800" : ""}`}>
                <td className="p-2">
                  <div className="font-medium">{r.worker}</div>
                  {r.aka && <div className="text-xs text-muted-foreground">aka {r.aka}</div>}
                  {r.rate_missing && (
                    <div className="text-xs font-medium text-red-700">No pay rate set — cannot pay</div>
                  )}
                  {r.llc_unassigned && (
                    <div className="text-xs font-medium text-amber-700 dark:text-amber-400">
                      Carries an adjustment or advance with no company set
                    </div>
                  )}
                </td>
                <td className="p-2">{r.worked_at}</td>
                <td className="p-2 text-right">{r.days}</td>
                <td className="p-2">
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.cls}`}>
                    {meta.label}
                  </span>
                </td>
                <td className="p-2 text-right">{r.rate_missing ? "—" : money(r.rate)}</td>
                <td className="p-2 text-right">{money(r.gross)}</td>
                <td className="p-2 text-right">{money(r.loan_deduction)}</td>
                <td className="p-2 text-right"><AdjustmentLines lines={r.adjustment_lines} total={r.adjustments} /></td>
                <td className="p-2 text-right font-medium">{money(r.net_payout)}</td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No workers on this company's draft for the period.</td></tr>
          )}

          {supplemental.length > 0 && (
            <>
              <tr className="border-t border-border bg-sky-50/70 dark:bg-sky-950/20">
                <td colSpan={9} className="p-2 text-xs font-semibold uppercase tracking-wide text-sky-800 dark:text-sky-300">
                  Not carried by this run — unapplied adjustments from an earlier period
                </td>
              </tr>
              {supplemental.map((r, i) => (
                <tr key={`supp-${r.out_staff_id}-${i}`} className="border-t border-border bg-sky-50/40 dark:bg-sky-950/10">
                  <td className="p-2">
                    <div className="font-medium">{r.worker}</div>
                    {r.supplemental_note && (
                      <div className="text-xs text-sky-800 dark:text-sky-300">{r.supplemental_note}</div>
                    )}
                  </td>
                  <td className="p-2 text-xs text-muted-foreground">No days this period</td>
                  <td className="p-2 text-right">—</td>
                  <td className="p-2">—</td>
                  <td className="p-2 text-right">—</td>
                  <td className="p-2 text-right">—</td>
                  <td className="p-2 text-right">—</td>
                  <td className="p-2 text-right"><AdjustmentLines lines={r.adjustment_lines} total={r.adjustments} /></td>
                  <td className="p-2 text-right font-medium">{money(r.net_payout)}</td>
                </tr>
              ))}
            </>
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot>
            <tr className="border-t-2 border-border bg-muted/60 font-semibold">
              <td className="p-2" colSpan={5}>Draft total</td>
              <td className="p-2 text-right">{money(totals.gross)}</td>
              <td className="p-2 text-right">{money(totals.loan)}</td>
              <td className="p-2 text-right">{money(totals.adj)}</td>
              <td className="p-2 text-right">{money(totals.net)}</td>
            </tr>
            {supplemental.length > 0 && (
              <tr className="border-t border-border bg-sky-50/70 text-sky-900 dark:bg-sky-950/20 dark:text-sky-200">
                <td className="p-2 text-xs font-normal" colSpan={8}>
                  Plus {supplemental.length} supplemental line{supplemental.length === 1 ? "" : "s"} this run will not
                  pay — record {supplemental.length === 1 ? "it" : "them"} from the Payments screen
                </td>
                <td className="p-2 text-right">{money(supplementalTotal)}</td>
              </tr>
            )}
          </tfoot>
        )}
      </table>
    </div>
  );
}

/**
 * The run's own lines, once built, with how each worker was paid.
 *
 * Three things the operator can act on live in this table:
 *   • the AMBER CHIP on a row the build counted fewer days for than the preview
 *     did, naming the dates and why (§2);
 *   • that row's OWN Record payment button, so a run is paid one person at a
 *     time (§3);
 *   • the checkbox, which is opt-in and refuses a worker with open days (§3).
 */
function RunEntriesTable({
  entries, selected, onToggle, selectable,
  shortfallByEntry = {}, openByEntry = {}, onPayRow,
  canUnwind, onVoid, onReissue,
  contextFor = () => ({ overrideText: null, others: [] }),
  llcLabelFor = (x) => x,
}) {
  // A voided payout is not a payout — it drops out of the run total exactly as
  // it drops out of v_payout_summary.
  const total = entries
    .filter((e) => !isVoided(e))
    .reduce((a, e) => a + (Number(e.net_disbursement) || 0), 0);
  const showActions = canUnwind && entries.some(canVoid);

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-muted/60 text-left">
            {selectable && <th className="w-8 p-2" />}
            <th className="p-2">Worker</th>
            <th className="p-2">Home</th>
            <th className="p-2 text-right">Days</th>
            <th className="p-2 text-right">Rate</th>
            <th className="p-2 text-right">Gross</th>
            <th className="p-2 text-right">Adjustments</th>
            <th className="p-2 text-right">Net</th>
            <th className="p-2">Paid</th>
            {showActions && <th className="p-2" />}
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => {
            const awaiting = isAwaitingPayment(e);
            const tone = PAYMENT_STATUS_TONE[e.payment_status] || PAYMENT_STATUS_TONE.pending;
            const missing = shortfallByEntry[e.entry_id] || null;
            const open = openByEntry[e.entry_id] || null;
            const bulkOk = isBulkSelectable(e, open);
            return (
              <tr key={e.entry_id} className="border-t border-border">
                {selectable && (
                  <td className="p-2">
                    {/* A worker with open days is not selectable for bulk — the
                        same house rule /payments enforces on Outstanding. Their
                        own button still works, behind a confirm step. */}
                    {open && awaiting ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-block cursor-help">
                            <Checkbox checked={false} disabled aria-label={`${e.staff_name} is not selectable`} />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs">
                          <p className="font-semibold">
                            {open.n} scheduled day{open.n === 1 ? "" : "s"} still open
                          </p>
                          <p>Not payable in a group. Use this row's own Record payment button.</p>
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Checkbox
                        checked={selected.includes(e.entry_id)}
                        onCheckedChange={() => onToggle(e.entry_id)}
                        disabled={!bulkOk}
                        aria-label={`Select ${e.staff_name}`}
                      />
                    )}
                  </td>
                )}
                <td className="p-2">
                  <div className={`font-medium ${isVoided(e) ? "line-through text-muted-foreground" : ""}`}>
                    {e.staff_name}
                  </div>
                  {/* Vendor linkage is SHOWN, never created or altered here. */}
                  {e.vendor_name ? (
                    <div className="text-xs text-muted-foreground">Vendor: {e.vendor_name}</div>
                  ) : (
                    <div className="text-xs text-muted-foreground">No linked vendor record</div>
                  )}
                  {/* Why this one will not reconcile — said before the money
                      moves, not discovered in January. */}
                  {awaiting && entryWarnings(e).map((w) => (
                    <div key={w} className="text-xs text-amber-700 dark:text-amber-400">{w}</div>
                  ))}
                  {e.reissued_from_entry_id && (
                    <div className="text-xs text-muted-foreground">Reissue of an earlier payment</div>
                  )}
                  {(() => {
                    const ctx = contextFor(e.staff_id, e.staff_name, e.facility_name);
                    return (
                      <>
                        {/* DEFECT 3 — this run pays one company; the other half is
                            named here so a paid row never reads as settled. */}
                        {ctx.others.length > 0 && !isVoided(e) && (
                          <div className="mt-0.5 text-xs font-medium text-sky-800 dark:text-sky-300">
                            Also owed by {ctx.others.map((c) => `${llcLabelFor(c.llc)} (${c.days} day${c.days === 1 ? "" : "s"})`).join(", ")} this period
                            — not on this run; {ctx.others.length + 1} payments in all.
                          </div>
                        )}
                        {/* DEFECT 4 — the override, where the company and home disagree. */}
                        {ctx.overrideText && (
                          <div className="mt-0.5 max-w-sm">
                            <OverrideNote compact text={ctx.overrideText} />
                          </div>
                        )}
                        {/* Deposit into another person's account. */}
                        {ctx.depositText && (
                          <div className="mt-0.5 max-w-sm">
                            <div className="mb-0.5"><DepositHolderBadge info={ctx.deposit} /></div>
                            <DepositHolderNote compact text={ctx.depositText} />
                          </div>
                        )}
                      </>
                    );
                  })()}
                </td>
                <td className="p-2">{e.facility_name || "—"}</td>
                <td className="p-2 text-right">
                  <div>{e.days_worked ?? "—"}</div>
                  {missing && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="mt-0.5 inline-flex cursor-help items-center rounded border border-amber-400 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                          {missing.missing} day{missing.missing === 1 ? "" : "s"} not counted
                        </span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-xs">
                        <p className="font-semibold">
                          The preview counted {missing.previewDays}; this run pays {missing.runDays}.
                        </p>
                        <p className="mt-1">
                          {missing.dates.length > 0
                            ? missing.dates.map(fmtDay).join(", ")
                            : "The excluded days are not on the schedule board."}
                        </p>
                        <p className="mt-1">
                          No approved or paid timecard stands behind
                          {missing.missing === 1 ? " it" : " them"}, so the run cannot pay for
                          {missing.missing === 1 ? " it" : " them"}.
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  )}
                </td>
                <td className="p-2 text-right">{e.rate == null ? "—" : money(e.rate)}</td>
                <td className="p-2 text-right">{money(e.gross_disbursement)}</td>
                <td className="p-2 text-right">
                  <AdjustmentLines lines={e.adjustment_lines} total={e.adjustments_total} />
                </td>
                <td className="p-2 text-right font-medium">{money(e.net_disbursement)}</td>
                <td className="p-2">
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tone}`}>
                    {e.payment_status}
                  </span>
                  {/* §3 — this row's own payment. A row already paid shows how
                      the money went out instead, below. */}
                  {awaiting && selectable && (
                    <div className="mt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canMarkPaid(e)}
                        onClick={() => onPayRow?.(e)}
                      >
                        Record payment
                      </Button>
                      {open && (
                        <div className="mt-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                          {open.n} open day{open.n === 1 ? "" : "s"} — you will be asked to confirm
                        </div>
                      )}
                    </div>
                  )}
                  {!awaiting && (
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {paymentMethodLabel(e.payment_method)}
                      {e.paid_date ? ` · ${e.paid_date}` : ""}
                      {e.payment_reference ? ` · ${e.payment_reference}` : ""}
                      {e.paid_by_name ? ` · by ${e.paid_by_name}` : ""}
                      {/* The register row this payout wrote. Its absence on a
                          paid row means the payment predates this write path. */}
                      {e.check_number ? ` · register ${e.check_number}` : ""}
                    </div>
                  )}
                  {isVoided(e) && e.voided_reason && (
                    <div className="mt-0.5 text-xs text-muted-foreground">Voided: {e.voided_reason}</div>
                  )}
                </td>
                {showActions && (
                  <td className="p-2 text-right whitespace-nowrap">
                    {canVoid(e) && (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => onVoid(e)}>Void</Button>
                        <Button variant="ghost" size="sm" onClick={() => onReissue(e)}>Reissue</Button>
                      </>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
          {entries.length === 0 && (
            <tr><td colSpan={(selectable ? 9 : 8) + (showActions ? 1 : 0)} className="p-6 text-center text-muted-foreground">This run has no lines.</td></tr>
          )}
        </tbody>
        {entries.length > 0 && (
          <tfoot>
            <tr className="border-t-2 border-border bg-muted/60 font-semibold">
              <td className="p-2" colSpan={selectable ? 7 : 6}>Run total</td>
              <td className="p-2 text-right">{money(total)}</td>
              <td className="p-2" />
              {showActions && <td className="p-2" />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
