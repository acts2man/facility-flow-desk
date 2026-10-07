import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import LoanFormDialog from "@/components/loans/LoanFormDialog";
import LoanDetail from "@/components/loans/LoanDetail";
import { getStaffLoansDetail } from "@/lib/loansData";
import { payoutKeys, invalidatePayoutQueries } from "@/lib/payoutQueries";
import {
  formatMoney, loanStatusLabel, loanStatusTone, loanDiscrepancies, nextDeductionSentence,
} from "@/lib/loanDisplay";

/**
 * Loans — the repayable advances this worker owes.
 *
 * This is the Loans section of the staff file. Each loan collapses to a summary
 * line and opens to its full repayment schedule, its reconciliation and the
 * actions (pause, resume, change the installment, record an outside payment,
 * write off). It sits beside Payout History because the two are read together:
 * what went out, and what is still owed back.
 *
 * Payroll-restricted, like Payout History — StaffDetail only mounts it when
 * canAccessPayroll passes, and every write behind it goes through an RPC that
 * re-checks finance access in Postgres.
 */
export default function StaffLoansCard({ staffId, staffName }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState(null);

  const q = useQuery({
    queryKey: payoutKeys.staffLoansDetail(staffId),
    queryFn: () => getStaffLoansDetail(staffId),
    enabled: !!staffId,
  });

  const loans = q.data || [];
  // A loan created or edited here changes what is owed back, and the Payments
  // screen and the payout preview both read loan balances — so refresh the
  // whole payout root, the same prefix a recorded payment refreshes.
  const refresh = () => invalidatePayoutQueries(qc);

  return (
    <Card className="mb-4">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <CardTitle className="text-sm text-muted-foreground">Advances</CardTitle>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add advance
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isLoading && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading advances…
          </div>
        )}
        {q.error && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            Failed to load advances: {q.error.message || String(q.error)}
          </div>
        )}
        {!q.isLoading && !q.error && loans.length === 0 && (
          <p className="py-4 text-center text-sm text-muted-foreground">No advances on file.</p>
        )}

        {loans.map((l) => {
          const open = openId === l.id;
          const problems = loanDiscrepancies(l).filter((p) => p.severity === "error");
          return (
            <div key={l.id} className="rounded-lg border border-border">
              <button
                type="button"
                className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left hover:bg-muted/40"
                onClick={() => setOpenId(open ? null : l.id)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{l.description || "Worker advance"}</span>
                    <span className="block text-xs text-muted-foreground">
                      {l.llc_id
                        ? l.llc_name
                        : <span className="text-red-700 dark:text-red-400">No lending company</span>}
                      {" · "}{nextDeductionSentence(l)}
                    </span>
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  {problems.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-400">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {problems.length === 1 ? "1 thing does not add up" : `${problems.length} things do not add up`}
                    </span>
                  )}
                  <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${loanStatusTone(l.status)}`}>
                    {loanStatusLabel(l.status)}
                  </span>
                  <span className="text-right">
                    <span className="block text-base font-semibold tabular-nums">
                      {formatMoney(l.balance_remaining)}
                    </span>
                    <span className="block text-[10px] text-muted-foreground">of {formatMoney(l.original_principal)}</span>
                  </span>
                </span>
              </button>
              {open && (
                <div className="border-t border-border p-3">
                  <LoanDetail loan={l} onChanged={refresh} />
                </div>
              )}
            </div>
          );
        })}
      </CardContent>

      {adding && (
        <LoanFormDialog
          staffId={staffId}
          staffName={staffName}
          onClose={() => setAdding(false)}
          onCreated={refresh}
        />
      )}
    </Card>
  );
}
