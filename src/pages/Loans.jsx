import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import LoanFormDialog from "@/components/loans/LoanFormDialog";
import LoanDetail from "@/components/loans/LoanDetail";
import { getLoansOverview, getLendingLlcs } from "@/lib/loansData";
import { llcShortName } from "@/lib/llcLabel";
import { payoutKeys } from "@/lib/payoutQueries";
import {
  formatMoney, loanStatusLabel, loanStatusTone, loanDiscrepancies,
  nextDeductionSentence, loanListTotals, LOAN_STATUS_LABELS,
} from "@/lib/loanDisplay";

const ALL = "__all__";

/**
 * Loans — every worker advance across every company.
 *
 * Until this screen existed there was no loans UI at all: the four live loans
 * were typed into the database by hand in SQL, and the only way to see one was
 * to open the worker's staff file, where a read-only card listed the
 * installments already taken.
 *
 * Companies are named, never coded — no row here renders a bare LLC-00NN. The
 * lending company is the column that matters most: it is whose money went out,
 * and therefore whose payout the repayment comes off and whose 1099 it lands
 * on. A loan with no lending company recorded is called out in red rather than
 * left looking ordinary, and it is returned by the company filter as well as
 * without it, because it is the row an operator filtering by company most needs
 * to find.
 *
 * Access is doubly gated, exactly like Payout Runs: PayrollAccessGuard blocks
 * the render for anyone outside the pay-rate tier, /loans is in PAYROLL_PATHS,
 * and every write goes through a staff_loan_* RPC that refuses anyone without
 * finance access.
 */
export default function Loans() {
  return (
    <PayrollAccessGuard>
      <LoansContent />
    </PayrollAccessGuard>
  );
}

function LoansContent() {
  const qc = useQueryClient();
  const [llcId, setLlcId] = useState(ALL);
  const [status, setStatus] = useState("active");
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);

  const llcQ = useQuery({ queryKey: ["loan-llcs"], queryFn: getLendingLlcs, staleTime: 5 * 60 * 1000 });
  const q = useQuery({
    queryKey: payoutKeys.loansOverview(llcId, status),
    queryFn: () => getLoansOverview({
      llcId: llcId === ALL ? null : llcId,
      status: status === ALL ? null : status,
    }),
  });

  const rows = useMemo(() => q.data || [], [q.data]);
  const totals = useMemo(() => loanListTotals(rows), [rows]);
  const refresh = () => qc.invalidateQueries({ queryKey: payoutKeys.loansOverview() });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader
        title="Advances"
        description="Repayable worker advances across every company: what went out, what has come back, and what the next payout will deduct."
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64">
          <label className="mb-1 block text-xs text-muted-foreground">Lending company</label>
          <Select value={llcId} onValueChange={setLlcId}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Every company</SelectItem>
              {(llcQ.data || []).map((l) => (
                <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="w-48">
          <label className="mb-1 block text-xs text-muted-foreground">Status</label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Every status</SelectItem>
              {Object.entries(LOAN_STATUS_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button className="ml-auto" onClick={() => setAdding(true)}>
          <Plus className="mr-1 h-4 w-4" /> Add advance
        </Button>
      </div>

      {/* Totals are summed in exact cents (src/lib/money.js), never through a
          chain of Number() calls that would drift on a balance. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <span><span className="font-semibold tabular-nums">{totals.count}</span> advance{totals.count === 1 ? "" : "s"}</span>
        <span>Outstanding <span className="font-semibold tabular-nums">{formatMoney(totals.outstanding)}</span></span>
        <span>Advanced <span className="font-semibold tabular-nums">{formatMoney(totals.advanced)}</span></span>
        {totals.paused > 0 && (
          <span className="text-amber-700 dark:text-amber-400">{totals.paused} paused</span>
        )}
        {totals.needsAttention > 0 && (
          <span className="inline-flex items-center gap-1 font-medium text-red-700 dark:text-red-400">
            <AlertTriangle className="h-3.5 w-3.5" />
            {totals.needsAttention} need{totals.needsAttention === 1 ? "s" : ""} attention
          </span>
        )}
      </div>

      {q.isLoading && (
        <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading advances…
        </div>
      )}
      {q.error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load advances: {q.error.message || String(q.error)}
        </div>
      )}

      {!q.isLoading && !q.error && (
        rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No advances match those filters.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>Worker</TableHead>
                  <TableHead>Lending company</TableHead>
                  <TableHead className="text-right">Principal</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead className="text-right">Installment</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Next deduction</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((l) => {
                  const open = openId === l.id;
                  const problems = loanDiscrepancies(l).filter((p) => p.severity === "error");
                  return (
                    <React.Fragment key={l.id}>
                      <TableRow
                        className="cursor-pointer"
                        onClick={() => setOpenId(open ? null : l.id)}
                      >
                        <TableCell className="align-top">
                          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </TableCell>
                        <TableCell className="align-top">
                          <Link
                            to={`/staff/${l.staff_id}`}
                            className="font-medium text-primary hover:underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {l.worker}
                          </Link>
                          {l.description && (
                            <span className="block text-xs text-muted-foreground">{l.description}</span>
                          )}
                          {problems.length > 0 && (
                            <span className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400">
                              <AlertTriangle className="h-3 w-3" />
                              {problems.map((p) => p.title).join(" · ")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="align-top text-sm">
                          {l.llc_id ? l.llc_name : (
                            <span className="font-medium text-red-700 dark:text-red-400">Not recorded</span>
                          )}
                        </TableCell>
                        <TableCell className="align-top text-right tabular-nums">{formatMoney(l.original_principal)}</TableCell>
                        <TableCell className="align-top text-right font-semibold tabular-nums">{formatMoney(l.balance_remaining)}</TableCell>
                        <TableCell className="align-top text-right tabular-nums">
                          {formatMoney(l.installment_amount)}
                          <span className="block text-[10px] text-muted-foreground">
                            {l.installments_paid} of {l.total_installments}
                          </span>
                        </TableCell>
                        <TableCell className="align-top">
                          <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${loanStatusTone(l.status)}`}>
                            {loanStatusLabel(l.status)}
                          </span>
                        </TableCell>
                        <TableCell className="align-top text-sm text-muted-foreground">
                          {nextDeductionSentence(l)}
                        </TableCell>
                      </TableRow>
                      {open && (
                        <TableRow>
                          <TableCell colSpan={8} className="bg-muted/20 p-4">
                            <LoanDetail loan={l} onChanged={refresh} />
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )
      )}

      {adding && (
        <LoanFormDialog onClose={() => setAdding(false)} onCreated={refresh} />
      )}
    </div>
  );
}
