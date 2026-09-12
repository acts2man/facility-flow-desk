import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { listAll } from "@/lib/paginatedFetch";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import {
  isResidentReimbursableCategoryId,
  pniTransactionIsUnlinked,
  findBankTransactionMatchesForPni,
  describePniCandidate,
} from "@/lib/pniMatching";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Reconciliation view: every hand-entered pni_transaction row NOT yet linked
 * to a bank transaction (pni_transaction.bank_transaction_id IS NULL), with
 * candidate bank transactions suggested via the SAME matching rule used at
 * Expense Coding save time (src/lib/pniMatching.js) — resident + exact
 * amount + within 7 days. One-click Link per candidate, never automatic.
 */
export default function PniUnlinkedMatches() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [linkingId, setLinkingId] = useState(null);

  const { data: pniTransactions = [], isLoading: loadingPni } = useQuery({
    queryKey: ["pni-transactions-unlinked-view"],
    queryFn: () => listAll("PniTransaction", "-transaction_date"),
  });

  const { data: allocations = [], isLoading: loadingAllocations } = useQuery({
    queryKey: ["transaction-allocations-for-pni-view"],
    queryFn: () => listAll("TransactionAllocation", "-created_at"),
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories-for-pni-view"],
    queryFn: () => listAll("ExpenseCategory", "code"),
  });

  const { data: bankTransactions = [], isLoading: loadingBank } = useQuery({
    queryKey: ["bank-transactions-for-pni-view"],
    queryFn: () => listAll("BankTransaction", "-transaction_date"),
    enabled: allocations.length > 0,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents-for-pni-view"],
    queryFn: () => listAll("Resident", "last_name"),
  });
  const residentById = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bankById = useMemo(() => Object.fromEntries(bankTransactions.map(b => [b.id, b])), [bankTransactions]);

  const unlinkedPni = useMemo(() => pniTransactions.filter(pniTransactionIsUnlinked), [pniTransactions]);

  // Pre-join resident-coded, reimbursable allocations to their bank
  // transaction — this is the candidate pool the matching helper searches.
  const codedRows = useMemo(() => {
    return allocations
      .filter(a => a.resident_id && isResidentReimbursableCategoryId(categories, a.expense_category_id))
      .map(a => ({ allocation: a, bankTransaction: bankById[a.bank_transaction_id] }))
      .filter(r => !!r.bankTransaction);
  }, [allocations, categories, bankById]);

  const rows = useMemo(() => {
    return unlinkedPni.map(pni => ({
      pni,
      resident: residentById[pni.resident_id],
      candidates: findBankTransactionMatchesForPni(codedRows, pni),
    }));
  }, [unlinkedPni, codedRows, residentById]);

  const unmatchedCandidateBankCount = useMemo(() => {
    const linkedBankIds = new Set(pniTransactions.filter(p => p.bank_transaction_id).map(p => p.bank_transaction_id));
    return new Set(
      codedRows.filter(r => !linkedBankIds.has(r.bankTransaction.id)).map(r => r.bankTransaction.id)
    ).size;
  }, [codedRows, pniTransactions]);

  const linkMutation = useMutation({
    mutationFn: async ({ pniId, bankTransactionId }) => {
      await base44.entities.PniTransaction.update(pniId, { bank_transaction_id: bankTransactionId });
    },
    onMutate: ({ pniId }) => setLinkingId(pniId),
    onSuccess: () => {
      toast({ title: "Linked" });
      qc.invalidateQueries({ queryKey: ["pni-transactions-unlinked-view"] });
      qc.invalidateQueries({ queryKey: ["pni-transactions-for-coding"] });
    },
    onError: (err) => toast({ title: "Link failed", description: err.message, variant: "destructive" }),
    onSettled: () => setLinkingId(null),
  });

  const loading = loadingPni || loadingAllocations || loadingBank;

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader
        title="Unlinked PNI Purchases"
        description="Hand-entered PNI purchases not yet tied to a bank transaction, with suggested matches (same resident, exact amount, within 7 days)."
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Unmatched PNI purchases</CardTitle></CardHeader>
          <CardContent><div className="text-2xl font-bold">{unlinkedPni.length}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Unmatched coded bank transactions (resident + PNI category, not yet linked to any purchase)</CardTitle></CardHeader>
          <CardContent><div className="text-2xl font-bold">{unmatchedCandidateBankCount}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center p-10 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mr-2" />Loading…</div>
          ) : rows.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="Nothing unlinked" description="Every PNI purchase is linked to a bank transaction." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>PNI Purchase</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Candidate bank transactions</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ pni, resident, candidates }) => {
                  const residentName = resident ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() : pni.resident_id;
                  return (
                    <TableRow key={pni.id}>
                      <TableCell className="whitespace-nowrap">{residentName || "—"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{describePniCandidate(pni)}</TableCell>
                      <TableCell>{fmt(pni.amount)}</TableCell>
                      <TableCell>
                        {candidates.length === 0 ? (
                          <span className="text-xs text-muted-foreground">No candidates</span>
                        ) : (
                          <div className="space-y-1">
                            {candidates.map(({ bankTransaction, allocation }) => (
                              <div key={bankTransaction.id} className="flex items-center justify-between gap-2 text-sm">
                                <span>
                                  {bankTransaction.transaction_date} — {bankTransaction.vendor_name || bankTransaction.description || "(no description)"} — {fmt(allocation.amount)}
                                </span>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={linkMutation.isPending && linkingId === pni.id}
                                  onClick={() => linkMutation.mutate({ pniId: pni.id, bankTransactionId: bankTransaction.id })}
                                >
                                  <Link2 className="w-3.5 h-3.5 mr-1" />Link
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {candidates.length > 1 && <Badge variant="outline">{candidates.length} matches</Badge>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
