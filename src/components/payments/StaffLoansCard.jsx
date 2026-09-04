import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import AddLoanDialog from "@/components/payments/AddLoanDialog";
import { getStaffLoans, getLlcs } from "@/lib/paymentsData";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

/**
 * Loans — the repayable advances this worker owes, and every installment
 * already taken against them.
 *
 * Payroll-restricted, like the Payout History card it sits beside. Read-only
 * apart from "Add loan": an installment is never created here, only by
 * recording a payment against the loan, so there is no edit control that could
 * move a balance without a payment behind it.
 */
export default function StaffLoansCard({ staffId, staffName }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);

  const q = useQuery({
    queryKey: ["staff-loans", staffId],
    queryFn: () => getStaffLoans(staffId),
    enabled: !!staffId,
  });
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  const llcName = (id) => (llcQ.data || []).find((l) => l.llc_id === id)?.name || id || "—";

  const loans = q.data || [];
  const active = loans.filter((l) => l.status === "active");
  const closed = loans.filter((l) => l.status !== "active");

  return (
    <Card className="mb-4">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <CardTitle className="text-sm text-muted-foreground">Loans</CardTitle>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add loan
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isLoading && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading loans…
          </div>
        )}
        {q.error && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            Failed to load loans: {q.error.message || String(q.error)}
          </div>
        )}

        {!q.isLoading && !q.error && loans.length === 0 && (
          <p className="py-4 text-center text-sm text-muted-foreground">No loans on file.</p>
        )}

        {[...active, ...closed].map((l) => {
          const paid = Number(l.installments_paid) || 0;
          const total = Number(l.total_installments) || 0;
          return (
            <div key={l.id} className="rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="font-medium">{l.description || "Loan"}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{llcName(l.llc_id)}</span>
                  {l.status !== "active" && (
                    <span className="ml-2 rounded border border-border px-1 text-[10px] uppercase text-muted-foreground">
                      {l.status.replace(/_/g, " ")}
                    </span>
                  )}
                </div>
                <div className="text-right">
                  <div className="text-lg font-semibold tabular-nums">{money(l.balance_remaining)}</div>
                  <div className="text-xs text-muted-foreground">still owed</div>
                </div>
              </div>

              <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">Principal</dt>
                  <dd className="tabular-nums">{money(l.original_principal)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Installment</dt>
                  <dd className="tabular-nums">{money(l.installment_amount)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Paid</dt>
                  <dd className="tabular-nums">{paid} of {total}</dd>
                </div>
              </dl>

              {(l.installments || []).length > 0 ? (
                <div className="mt-3 border-t border-border pt-2">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-xs">Taken</TableHead>
                        <TableHead className="text-xs">Period</TableHead>
                        <TableHead className="text-right text-xs">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {l.installments.map((i) => (
                        <TableRow key={i.id}>
                          <TableCell className="text-sm whitespace-nowrap">{fmtDate(i.taken_on)}</TableCell>
                          <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                            {fmtDate(i.period_start)} – {fmtDate(i.period_end)}
                          </TableCell>
                          <TableCell className="text-right text-sm tabular-nums">{money(i.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  No installments taken yet.
                </p>
              )}
            </div>
          );
        })}

        {loans.length > 0 && (
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3 w-3 shrink-0" />
            Installments are never taken automatically — one is written only when a payment is
            recorded against the loan.
          </p>
        )}
      </CardContent>

      {adding && (
        <AddLoanDialog
          staffId={staffId}
          staffName={staffName}
          onClose={() => setAdding(false)}
          onCreated={() => {
            qc.invalidateQueries({ queryKey: ["staff-loans", staffId] });
            qc.invalidateQueries({ queryKey: ["payments-loans", staffId] });
          }}
        />
      )}
    </Card>
  );
}
