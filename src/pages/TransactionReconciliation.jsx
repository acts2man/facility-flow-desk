import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO } from "date-fns";
import { CheckCircle2, Circle, Calendar, Filter, Link2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import TransactionPairingDialog from "@/components/TransactionPairingDialog";
import { useToast } from "@/components/ui/use-toast";
import { useLLC } from "@/components/finance/LLCContext";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import ManualBankTransactionDialog from "@/components/finance/ManualBankTransactionDialog";
import { Plus } from "lucide-react";

// Same gate as /bank-import (PR #34). The button below is hidden from
// other roles; the dialog itself is unguarded.
const MANUAL_ENTRY_ROLES = new Set([
  "app_manager",
  "executive_director",
  "accounting_manager",
  "resident_services_coordinator",
]);

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function ReconcileButton({ transaction, onReconcile, isLoading }) {
  if (transaction.reconciled) {
    return (
      <Badge className="bg-emerald-100 text-emerald-700 text-xs gap-1">
        <CheckCircle2 className="w-3 h-3" />
        Reconciled
      </Badge>
    );
  }

  return (
    <Button
      size="sm"
      variant="outline"
      className="h-7 text-xs"
      onClick={() => onReconcile(transaction.id)}
      disabled={isLoading}
    >
      {isLoading ? "..." : "Mark Reconciled"}
    </Button>
  );
}

function TransactionReconciliationInner() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { currentLLC, selectedLLCId, scopeLLCIds } = useLLC();
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), "yyyy-MM"));
  const [showUnreconciledOnly, setShowUnreconciledOnly] = useState(true);
  const [showUnpairedOnly, setShowUnpairedOnly] = useState(false);
  const [manualEntryOpen, setManualEntryOpen] = useState(false);

  // Role check for the "Add transaction" button. Same gate as /bank-import.
  const { data: functionalRole = null } = useQuery({
    queryKey: ["my-functional-role"],
    queryFn: async () => {
      const me = await base44.auth.me();
      if (!me?.email) return null;
      const a = await base44.entities.FunctionalAssignment.filter({ user_email: me.email });
      return a?.[0]?.assigned_role || null;
    },
  });
  const canAddManually = MANUAL_ENTRY_ROLES.has(functionalRole);
  const [pairingDialogOpen, setPairingDialogOpen] = useState(false);
  const [selectedForPairing, setSelectedForPairing] = useState(null);

  const { data: currentUser } = useQuery({
    queryKey: ["me"],
    queryFn: () => base44.auth.me(),
  });

  // CLAUDE.md §3 rule 3 says records should store the canonical custom llc_id
  // (e.g. "LLC-0012") rather than the entity id. In practice, BankAccount
  // records may have been created before A.1.5 enforced this convention, so
  // BankAccount.llc_id can store either form. We side-step the question by
  // scoping through bank_account_id, which is unambiguous: resolve all bank
  // accounts that belong to this LLC under either format, then filter
  // BankTransactions by bank_account_id IN that set. This is robust to the
  // existing data drift and makes the page query format-agnostic.
  const scopedLlcId = scopeLLCIds && scopeLLCIds.length === 1 ? scopeLLCIds[0] : null;

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts-for-llc", currentLLC?.id, scopedLlcId],
    queryFn: async () => {
      // Try the canonical custom code first.
      const byCode = scopedLlcId
        ? await base44.entities.BankAccount.filter({ llc_id: scopedLlcId })
        : [];
      if (byCode.length > 0) return byCode;
      // Fallback: BankAccount may store the entity id rather than the
      // canonical code. Try that next.
      if (currentLLC?.id && currentLLC.id !== scopedLlcId) {
        const byEntityId = await base44.entities.BankAccount.filter({ llc_id: currentLLC.id });
        if (byEntityId.length > 0) return byEntityId;
      }
      return [];
    },
    enabled: !!scopedLlcId,
  });
  const bankAccountIds = useMemo(() => bankAccounts.map(b => b.id), [bankAccounts]);

  const { data: transactions = [], isLoading } = useQuery({
    queryKey: ["bank-transactions", "reconciliation", bankAccountIds],
    queryFn: () => base44.entities.BankTransaction.filter(
      { bank_account_id: { $in: bankAccountIds } },
      "",
      5000,
    ),
    enabled: bankAccountIds.length > 0,
  });

  const reconcileMutation = useMutation({
    mutationFn: async (transactionId) => {
      await base44.entities.BankTransaction.update(transactionId, {
        reconciled: true,
        reconciled_at: new Date().toISOString(),
        reconciled_by_user_id: currentUser?.id,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    },
  });

  const pairingMutation = useMutation({
    mutationFn: async (pairingData) => {
      // Create the pairing record
      await base44.entities.BankTransactionPairing.create({
        ...pairingData,
        paired_at: new Date().toISOString(),
        paired_by_user_id: currentUser?.id,
      });

      // Update both transactions with pairing info
      await Promise.all([
        base44.entities.BankTransaction.update(pairingData.transaction_a_id, {
          paired_transaction_id: pairingData.transaction_b_id,
          pairing_type: pairingData.pairing_type,
        }),
        base44.entities.BankTransaction.update(pairingData.transaction_b_id, {
          paired_transaction_id: pairingData.transaction_a_id,
          pairing_type: pairingData.pairing_type,
        }),
      ]);
    },
    onSuccess: () => {
      toast({ title: "Transactions paired successfully" });
      setPairingDialogOpen(false);
      setSelectedForPairing(null);
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    },
    onError: (err) => {
      toast({ title: "Error pairing transactions", description: err.message, variant: "destructive" });
    },
  });

  // Group transactions by statement_month
  const monthlyData = useMemo(() => {
    const groups = {};

    transactions.forEach(t => {
      const month = t.statement_month || "unknown";
      if (!groups[month]) {
        groups[month] = { month, transactions: [], reconciled: 0, unreconciled: 0, total: 0 };
      }
      groups[month].transactions.push(t);
      groups[month].total += Math.abs(t.amount || 0);
      if (t.reconciled) {
        groups[month].reconciled++;
      } else {
        groups[month].unreconciled++;
      }
    });

    return Object.values(groups).sort((a, b) => b.month.localeCompare(a.month));
  }, [transactions]);

  // Auto-select the most recent month with data when the current selection
  // doesn't match anything (e.g. fresh page load before any data exists for
  // today's month, or after switching LLC). monthlyData is sorted desc, so
  // [0] is the most recent month.
  useEffect(() => {
    if (monthlyData.length === 0) return;
    if (!monthlyData.some(m => m.month === selectedMonth)) {
      setSelectedMonth(monthlyData[0].month);
    }
  }, [monthlyData, selectedMonth]);

  // Filter by selected month
  const selectedMonthData = monthlyData.find(m => m.month === selectedMonth);
  const filteredTransactions = useMemo(() => {
    if (!selectedMonthData) return [];
    let filtered = selectedMonthData.transactions;
    if (showUnreconciledOnly) {
      filtered = filtered.filter(t => !t.reconciled);
    }
    if (showUnpairedOnly) {
      filtered = filtered.filter(t => !t.paired_transaction_id);
    }
    return filtered.sort((a, b) => new Date(b.transaction_date) - new Date(a.transaction_date));
  }, [selectedMonthData, showUnreconciledOnly, showUnpairedOnly]);

  // Summary stats
  const stats = useMemo(() => {
    if (!selectedMonthData) return { reconciled: 0, unreconciled: 0, total: 0, reconciledAmount: 0, unreconciledAmount: 0 };

    let reconciledAmount = 0;
    let unreconciledAmount = 0;

    selectedMonthData.transactions.forEach(t => {
      const amount = Math.abs(t.amount || 0);
      if (t.reconciled) {
        reconciledAmount += amount;
      } else {
        unreconciledAmount += amount;
      }
    });

    return {
      reconciled: selectedMonthData.reconciled,
      unreconciled: selectedMonthData.unreconciled,
      total: selectedMonthData.reconciled + selectedMonthData.unreconciled,
      reconciledAmount,
      unreconciledAmount,
    };
  }, [selectedMonthData]);

  const progressPct = stats.total > 0 ? Math.round((stats.reconciled / stats.total) * 100) : 0;

  // Fail-loud on facility-scope (`fac:xxx`) until proper facility-level filtering is built (see docs/followups.md).
  if (selectedLLCId === "all" || !selectedLLCId || (typeof selectedLLCId === "string" && selectedLLCId.startsWith("fac:"))) {
    return (
      <div>
        <PageHeader
          title="Transaction Reconciliation"
          description="Verify and mark transactions as reconciled by month"
        />
        <div className="mb-6"><ScopeSelector /></div>
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground text-sm">
            Please select a specific LLC to reconcile.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Transaction Reconciliation"
        description={`Verify and mark transactions as reconciled — ${currentLLC?.name || "selected LLC"}`}
      />
      <div className="mb-6"><ScopeSelector /></div>

      {/* Month selector & filters */}
      <div className="flex flex-wrap gap-3 mb-6 items-center">
        {canAddManually && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs gap-1.5"
            onClick={() => setManualEntryOpen(true)}
          >
            <Plus className="w-3.5 h-3.5" />
            Add transaction
          </Button>
        )}
        <Select value={selectedMonth} onValueChange={setSelectedMonth}>
          <SelectTrigger className="w-40 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {monthlyData.map(m => (
              <SelectItem key={m.month} value={m.month}>
                {m.month} ({m.unreconciled} pending)
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-3">
          <Filter className="w-4 h-4 text-muted-foreground" />
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={showUnreconciledOnly}
              onChange={e => setShowUnreconciledOnly(e.target.checked)}
              className="w-3.5 h-3.5"
            />
            Unreconciled only
          </label>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={showUnpairedOnly}
              onChange={e => setShowUnpairedOnly(e.target.checked)}
              className="w-3.5 h-3.5"
            />
            Unpaired transfers only
          </label>
        </div>
      </div>

      {/* Month summary */}
      {selectedMonthData && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mb-6">
            <Card>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground mb-1">Reconciled</p>
                <p className="text-lg font-bold text-emerald-600">{stats.reconciled}</p>
                <p className="text-xs text-muted-foreground mt-1">{fmt(stats.reconciledAmount)}</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground mb-1">Pending</p>
                <p className="text-lg font-bold text-amber-600">{stats.unreconciled}</p>
                <p className="text-xs text-muted-foreground mt-1">{fmt(stats.unreconciledAmount)}</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground mb-1">Total Transactions</p>
                <p className="text-lg font-bold">{stats.total}</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground mb-1">Progress</p>
                <p className="text-lg font-bold text-primary">{progressPct}%</p>
                <div className="h-1.5 bg-muted rounded-full mt-1 overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      {/* Transactions table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : !selectedMonthData ? (
            <EmptyState icon={Calendar} title="No data" description="Select a month with transactions" />
          ) : filteredTransactions.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="All set" description="No unreconciled transactions for this month" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Vendor</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-40">Pairing</TableHead>
                    <TableHead className="w-32">Action</TableHead>
                  </TableRow>
              </TableHeader>
              <TableBody>
                {filteredTransactions.map(t => (
                  <TableRow key={t.id} className={t.reconciled ? "bg-emerald-50" : ""}>
                    <TableCell className="text-xs text-muted-foreground">
                      {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-sm max-w-xs truncate">{t.description}</TableCell>
                    <TableCell className="text-xs">
                      {t.vendor_name ? (
                        <Badge variant="outline" className="text-xs">{t.vendor_name}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground italic">Unset</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono font-semibold text-sm">{fmt(t.amount)}</TableCell>
                    <TableCell className="text-xs">
                      {t.reconciled ? (
                        <div className="flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span className="text-xs">
                            {t.reconciled_at ? format(parseISO(t.reconciled_at), "MMM d") : "—"}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 text-amber-700">
                          <Circle className="w-3.5 h-3.5" />
                          Pending
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                       {t.paired_transaction_id ? (
                         <Badge className="bg-green-100 text-green-700 gap-1">
                           <Link2 className="w-3 h-3" />
                           {t.pairing_type === "intercompany_transfer" ? "Transfer" : "Loan"}
                         </Badge>
                       ) : (
                         <Button
                           size="sm"
                           variant="outline"
                           className="h-6 text-xs gap-1"
                           onClick={() => {
                             setSelectedForPairing(t);
                             setPairingDialogOpen(true);
                           }}
                         >
                           <Link2 className="w-3 h-3" />
                           Pair
                         </Button>
                       )}
                     </TableCell>
                     <TableCell>
                       <ReconcileButton
                         transaction={t}
                         onReconcile={(id) => reconcileMutation.mutate(id)}
                         isLoading={reconcileMutation.isPending}
                       />
                     </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <TransactionPairingDialog
        isOpen={pairingDialogOpen}
        transaction={selectedForPairing}
        allTransactions={transactions}
        onClose={() => {
          setPairingDialogOpen(false);
          setSelectedForPairing(null);
        }}
        onPaired={(pairingData) => pairingMutation.mutate(pairingData)}
        isLoading={pairingMutation.isPending}
      />

      {canAddManually && (
        <ManualBankTransactionDialog
          open={manualEntryOpen}
          onOpenChange={setManualEntryOpen}
          llcIdFilter={scopedLlcId}
        />
      )}
    </div>
  );
}

export default function TransactionReconciliation() {
  return (
    <FinanceWrapper>
      <TransactionReconciliationInner />
    </FinanceWrapper>
  );
}