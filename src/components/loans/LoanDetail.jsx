import { scrubOwnerName } from "@/lib/userVisibility";
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Loader2, AlertTriangle, Info, Pause, Play, Pencil, HandCoins, Ban, ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getLoanSchedule, getLoanEvents, loanMethodLabel } from "@/lib/loansData";
import {
  formatMoney, loanStatusLabel, loanStatusTone, loanDiscrepancies,
  nextDeductionSentence, scheduleRowLabel, shortDate, longDate, repaidToDate,
} from "@/lib/loanDisplay";
import {
  PauseLoanDialog, ResumeLoanDialog, ChangeInstallmentDialog,
  RecordCashPaymentDialog, WriteOffLoanDialog,
} from "@/components/loans/LoanActionDialogs";

const ROW_TONE = {
  advance: "",
  installment: "",
  cash_payment: "",
  legacy_deduction: "opacity-60",
  write_off: "",
  scheduled: "text-muted-foreground",
};

/**
 * One loan in full: the reconciliation, the repayment schedule and the trail of
 * who did what.
 *
 * ── THE SCHEDULE IS ONE ROW PER PAY PERIOD, PLUS THE THINGS THAT ARE NOT ────
 * Everything that has already happened comes first, in the order it happened:
 * the advance, each installment actually deducted (linked to the payout run it
 * came out of, where the run is known), and any repayment made outside a
 * payout. Then the pay periods still to come. The running balance only moves on
 * rows that count — a legacy row is shown and explicitly not counted, because
 * counting it would double-count money already in the installment ledger.
 *
 * ── IT DOES NOT PICK A WINNER ──────────────────────────────────────────────
 * Where the stored counter or balance disagrees with the installment rows, the
 * disagreement is stated at the top with both figures. Neither is quietly
 * corrected: the payout engine reads the stored balance, so a screen that
 * silently rendered the computed one would be showing an amount that is not the
 * one about to be deducted.
 */
export default function LoanDetail({ loan, onChanged, showActions = true }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState(null);

  const scheduleQ = useQuery({
    queryKey: ["loan-schedule", loan?.id],
    queryFn: () => getLoanSchedule(loan.id),
    enabled: !!loan?.id,
  });
  const eventsQ = useQuery({
    queryKey: ["loan-events", loan?.id],
    queryFn: () => getLoanEvents(loan.id),
    enabled: !!loan?.id,
  });

  if (!loan) return null;

  const problems = loanDiscrepancies(loan);
  const refresh = async (result) => {
    await qc.invalidateQueries({ queryKey: ["loan-schedule", loan.id] });
    await qc.invalidateQueries({ queryKey: ["loan-events", loan.id] });
    await onChanged?.(result);
  };
  const close = () => setDialog(null);

  return (
    <div className="space-y-4">
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold">{loan.description || "Worker advance"}</span>
            <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${loanStatusTone(loan.status)}`}>
              {loanStatusLabel(loan.status)}
            </span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {loan.llc_id ? (
              <>Lent by <span className="font-medium text-foreground">{loan.llc_name}</span></>
            ) : (
              <span className="text-red-700 dark:text-red-400">No lending company recorded</span>
            )}
            {loan.advanced_on && <> · advanced {longDate(loan.advanced_on)}</>}
            {loan.advance_method && <> by {loanMethodLabel(loan.advance_method)}</>}
            {loan.advance_reference && <> · {loan.advance_reference}</>}
          </p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-semibold tabular-nums">{formatMoney(loan.balance_remaining)}</div>
          <div className="text-xs text-muted-foreground">still owed</div>
        </div>
      </div>

      {/* ── The figures ────────────────────────────────────────────────── */}
      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Principal</dt>
          <dd className="tabular-nums">{formatMoney(loan.original_principal)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Repaid to date</dt>
          <dd className="tabular-nums">{formatMoney(repaidToDate(loan))}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Installment</dt>
          <dd className="tabular-nums">
            {formatMoney(loan.installment_amount)}
            <span className="ml-1 text-xs text-muted-foreground">
              · {loan.installments_paid} of {loan.total_installments} taken
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Next deduction</dt>
          <dd className="text-sm">{nextDeductionSentence(loan)}</dd>
        </div>
      </dl>

      {/* ── What does not add up ───────────────────────────────────────── */}
      {problems.map((p) => (
        <div
          key={p.key}
          className={`flex items-start gap-2 rounded-md border p-3 text-sm ${
            p.severity === "error"
              ? "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
              : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span><span className="font-semibold">{p.title}.</span> {p.detail}</span>
        </div>
      ))}

      {/* ── Actions ────────────────────────────────────────────────────── */}
      {showActions && (
        <div className="flex flex-wrap gap-2">
          {loan.status === "active" && (
            <Button size="sm" variant="outline" onClick={() => setDialog("pause")}>
              <Pause className="mr-1 h-3.5 w-3.5" /> Pause
            </Button>
          )}
          {loan.status === "paused" && (
            <Button size="sm" variant="outline" onClick={() => setDialog("resume")}>
              <Play className="mr-1 h-3.5 w-3.5" /> Resume
            </Button>
          )}
          {(loan.status === "active" || loan.status === "paused") && (
            <>
              <Button size="sm" variant="outline" onClick={() => setDialog("installment")}>
                <Pencil className="mr-1 h-3.5 w-3.5" /> Change installment
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDialog("cash")}>
                <HandCoins className="mr-1 h-3.5 w-3.5" /> Record outside payment
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDialog("writeoff")}>
                <Ban className="mr-1 h-3.5 w-3.5" /> Write off
              </Button>
            </>
          )}
        </div>
      )}

      {/* ── The repayment schedule ─────────────────────────────────────── */}
      <div>
        <h4 className="mb-2 text-sm font-semibold">Repayment schedule</h4>
        {scheduleQ.isLoading && (
          <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the schedule…
          </div>
        )}
        {scheduleQ.error && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            Failed to load the schedule: {scheduleQ.error.message || String(scheduleQ.error)}
          </div>
        )}
        {!scheduleQ.isLoading && !scheduleQ.error && (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">Date</TableHead>
                  <TableHead className="text-xs">Pay period</TableHead>
                  <TableHead className="text-xs">What</TableHead>
                  <TableHead className="text-right text-xs">Scheduled</TableHead>
                  <TableHead className="text-right text-xs">Deducted</TableHead>
                  <TableHead className="text-right text-xs">Balance</TableHead>
                  <TableHead className="text-xs">Payout run</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(scheduleQ.data || []).map((r) => (
                  <TableRow key={r.seq} className={ROW_TONE[r.row_kind] || ""}>
                    <TableCell className="whitespace-nowrap text-sm">{shortDate(r.event_date)}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {r.period_start ? `${shortDate(r.period_start)}–${shortDate(r.period_end)}` : "—"}
                    </TableCell>
                    <TableCell className="text-sm">
                      {scheduleRowLabel(r.row_kind)}
                      {/* The advance is money going OUT, not a repayment, so its
                          amount belongs here rather than in the Deducted column. */}
                      {r.row_kind === "advance" && (
                        <span className="ml-1 tabular-nums">{formatMoney(loan.original_principal)}</span>
                      )}
                      {r.note && (
                        <span className="block text-xs text-muted-foreground">{r.note}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {r.scheduled ? formatMoney(r.scheduled) : "—"}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {r.deducted ? formatMoney(r.deducted) : "—"}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {formatMoney(r.balance_after)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.batch_id ? (
                        <Link
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                          to={`/payout-runs?period=${r.period_start}&llc=${encodeURIComponent(r.batch_llc_id || "")}`}
                        >
                          {r.batch_llc_name} <ExternalLink className="h-3 w-3" />
                        </Link>
                      ) : r.row_kind === "installment" ? (
                        <span className="text-xs text-muted-foreground">
                          Recorded before runs were linked
                        </span>
                      ) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {(scheduleQ.data || []).some((r) => r.row_kind === "legacy_deduction") && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3 w-3 shrink-0" />
            A greyed &ldquo;legacy record&rdquo; row is a July 2026 entry that recorded a PAYROLL
            deduction in the outside-payments table before the installment ledger existed. It is
            shown for completeness and is deliberately not counted — the same money is already in
            the installment rows.
          </p>
        )}
      </div>

      {/* ── Who did what ───────────────────────────────────────────────── */}
      <div>
        <h4 className="mb-2 text-sm font-semibold">History</h4>
        {eventsQ.isLoading ? (
          <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : (eventsQ.data || []).length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing recorded.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {(eventsQ.data || []).map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-2 border-b border-border/60 pb-1">
                <span className="font-medium capitalize">{String(e.event_type).replace(/_/g, " ")}</span>
                {e.from_value && e.to_value && (
                  <span className="tabular-nums text-muted-foreground">{e.from_value} → {e.to_value}</span>
                )}
                <span className="text-muted-foreground">
                  {scrubOwnerName(e.actor_name) || "no recorded actor"} ·{" "}
                  {new Date(e.occurred_at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })}
                </span>
                {e.reason && <span className="w-full text-xs text-muted-foreground">{e.reason}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {dialog === "pause" && <PauseLoanDialog loan={loan} onClose={close} onDone={refresh} />}
      {dialog === "resume" && <ResumeLoanDialog loan={loan} onClose={close} onDone={refresh} />}
      {dialog === "installment" && <ChangeInstallmentDialog loan={loan} onClose={close} onDone={refresh} />}
      {dialog === "cash" && <RecordCashPaymentDialog loan={loan} onClose={close} onDone={refresh} />}
      {dialog === "writeoff" && <WriteOffLoanDialog loan={loan} onClose={close} onDone={refresh} />}
    </div>
  );
}
