import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Loader2, AlertTriangle, CheckCircle2, Clock, Lock, Banknote, Archive,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import MarkPaidDialog from "@/components/payroll/MarkPaidDialog";
import VoidPaymentDialog from "@/components/payroll/VoidPaymentDialog";
import { getPayoutPreview } from "@/lib/schedulingData";
import {
  getPayoutRuns, getPayoutRunEntries, openPayoutRun, approvePayoutRun, closePayoutRun,
} from "@/lib/payoutRunsData";
import {
  payoutRunStateLabel, isRunStarted, canRecordPayments, isAwaitingPayment,
  splitEntriesForPayment, paymentMethodLabel,
} from "@/lib/payoutRunState";
import { canVoid, isVoided, entryWarnings } from "@/lib/payoutRun";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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
  const [payDialog, setPayDialog] = useState(null);   // { entries, presetMethod }
  const [voidDialog, setVoidDialog] = useState(null); // { row, mode: 'void' | 'reissue' }

  const periodKey = [period?.period_start, period?.period_end];

  const runsQ = useQuery({
    queryKey: ["payout-runs", ...periodKey],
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
    queryKey: ["sched-payout", ...periodKey],
    queryFn: () => getPayoutPreview(period.period_start, period.period_end),
    enabled: !!period?.period_start,
  });
  const previewRows = useMemo(
    () => (previewQ.data || []).filter((r) => r.paying_llc === llcId),
    [previewQ.data, llcId],
  );

  const entriesQ = useQuery({
    queryKey: ["payout-run-entries", run?.batch_id],
    queryFn: () => getPayoutRunEntries(run.batch_id),
    enabled: !!run?.batch_id,
  });
  const entries = useMemo(() => entriesQ.data || [], [entriesQ.data]);

  const { awaiting, directDeposit } = useMemo(() => splitEntriesForPayment(entries), [entries]);

  const dayStats = useMemo(() => {
    const s = { total: 0, confirmed: 0, projected: 0, mixed: 0 };
    previewRows.forEach((r) => {
      const d = Number(r.days) || 0;
      s.total += d;
      if (r.day_source === "timecard") s.confirmed += d;
      else if (r.day_source === "mixed") s.mixed += d;
      else s.projected += d;
    });
    return s;
  }, [previewRows]);

  const companyName = llcLabelFor(llcId) || run?.llc_name || llcId;

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["payout-runs"] }),
      qc.invalidateQueries({ queryKey: ["payout-run-entries"] }),
      qc.invalidateQueries({ queryKey: ["sched-payout"] }),
    ]);
  };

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
          `${r?.loan_installments_recorded ?? 0} loan installment(s) recorded`,
          r?.pay_period_closed ? "pay period closed" : "pay period still open — other companies have runs in flight",
        ].join(" · "),
    );

  const toggle = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  if (!period?.period_start) return null;

  const loading = runsQ.isLoading || previewQ.isLoading || (!!run?.batch_id && entriesQ.isLoading);

  return (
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

      {/* Counts, not blocks. Unconfirmed days and unapproved reports are
          surfaced so the operator knows what they are approving; neither one
          stops the run or changes a single amount. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <span className="flex items-center gap-1.5 font-semibold">
          <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
          {dayStats.confirmed} of {dayStats.total} days confirmed by a time report
        </span>
        {dayStats.projected + dayStats.mixed > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <Clock className="h-4 w-4" />
            {dayStats.projected} projected from the schedule board
            {dayStats.mixed > 0 ? ` · ${dayStats.mixed} mixed` : ""}
          </span>
        )}
        {Number(run?.unapproved_reports) > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <Clock className="h-4 w-4" />
            {run.unapproved_reports} time report{Number(run.unapproved_reports) === 1 ? "" : "s"} still waiting on approval
          </span>
        )}
        {Number(run?.llc_unassigned_rows) > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            {run.llc_unassigned_rows} row{Number(run.llc_unassigned_rows) === 1 ? "" : "s"} carrying an adjustment or loan
            with no company set — lending company not set
          </span>
        )}
      </div>

      {/* ── The single next action for this state ───────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        {!started && (
          <Button onClick={handleBuild} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Build draft run for {companyName}
          </Button>
        )}
        {status === "draft" && (
          <Button onClick={handleApprove} disabled={busy}>
            <Lock className="mr-2 h-4 w-4" /> Approve amounts
          </Button>
        )}
        {canRecordPayments(status) && (
          <>
            <Button
              onClick={() => setPayDialog({ entries: directDeposit, presetMethod: "direct_deposit" })}
              disabled={busy || directDeposit.length === 0}
            >
              <Banknote className="mr-2 h-4 w-4" />
              Mark {directDeposit.length} direct-deposit worker{directDeposit.length === 1 ? "" : "s"} paid
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                setPayDialog({ entries: awaiting.filter((e) => selected.includes(e.entry_id)) })
              }
              disabled={busy || selected.length === 0}
            >
              Record payment for {selected.length} selected
            </Button>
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
          entries={entries}
          selected={selected}
          onToggle={toggle}
          selectable={canRecordPayments(status)}
          // A closed run is settled: nothing is voided or reissued out of it.
          canUnwind={status !== "closed"}
          onVoid={(row) => setVoidDialog({ row, mode: "void" })}
          onReissue={(row) => setVoidDialog({ row, mode: "reissue" })}
        />
      ) : (
        <DraftTable rows={previewRows} />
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
          onRecorded={async () => {
            setPayDialog(null);
            setSelected([]);
            await refresh();
          }}
        />
      )}
    </div>
  );
}

/** The DRAFT view — get_period_payout_preview, filtered to this company. */
function DraftTable({ rows }) {
  const totals = rows.reduce(
    (a, r) => {
      a.gross += Number(r.gross) || 0;
      a.loan += Number(r.loan_deduction) || 0;
      a.adj += Number(r.adjustments) || 0;
      a.net += Number(r.net_payout) || 0;
      return a;
    },
    { gross: 0, loan: 0, adj: 0, net: 0 },
  );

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
            <th className="p-2 text-right">Loan</th>
            <th className="p-2 text-right">Adjustments</th>
            <th className="p-2 text-right">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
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
                      Carries an adjustment or loan with no company set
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
                <td className="p-2 text-right">{money(r.adjustments)}</td>
                <td className="p-2 text-right font-medium">{money(r.net_payout)}</td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No workers on this company's draft for the period.</td></tr>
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
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** The run's own lines, once built, with how each worker was paid. */
function RunEntriesTable({ entries, selected, onToggle, selectable, canUnwind, onVoid, onReissue }) {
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
            return (
              <tr key={e.entry_id} className="border-t border-border">
                {selectable && (
                  <td className="p-2">
                    <Checkbox
                      checked={selected.includes(e.entry_id)}
                      onCheckedChange={() => onToggle(e.entry_id)}
                      disabled={!awaiting}
                      aria-label={`Select ${e.staff_name}`}
                    />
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
                </td>
                <td className="p-2">{e.facility_name || "—"}</td>
                <td className="p-2 text-right">{e.days_worked ?? "—"}</td>
                <td className="p-2 text-right">{e.rate == null ? "—" : money(e.rate)}</td>
                <td className="p-2 text-right">{money(e.gross_disbursement)}</td>
                <td className="p-2 text-right">{money(e.adjustments_total)}</td>
                <td className="p-2 text-right font-medium">{money(e.net_disbursement)}</td>
                <td className="p-2">
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tone}`}>
                    {e.payment_status}
                  </span>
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
