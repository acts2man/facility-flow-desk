import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, subDays, parseISO } from "date-fns";
import { CheckSquare, Square, CheckCircle, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import { useLLC } from "@/components/finance/LLCContext";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import { useToast } from "@/components/ui/use-toast";
import BankMatchingTab from "@/components/finance/BankMatchingTab";

function ReconciliationInner() {
  const [activeTab, setActiveTab] = useState("ledger"); // Add this state hook at top
  const { currentLLC, selectedLLCId } = useLLC();
  const { toast } = useToast();
  const qc = useQueryClient();

  const today = format(new Date(), "yyyy-MM-dd");
  const thirtyAgo = format(subDays(new Date(), 30), "yyyy-MM-dd");

  const [selectedAccount, setSelectedAccount] = useState("");
  const [startDate, setStartDate] = useState(thirtyAgo);
  const [endDate, setEndDate] = useState(today);
  const [endingBalance, setEndingBalance] = useState("");
  const [checked, setChecked] = useState({});

  const { data: accounts = [] } = useQuery({
    queryKey: ["bank-accounts", selectedLLCId],
    queryFn: () => base44.entities.BankAccount.filter({ llc_id: selectedLLCId, status: "active" }),
    enabled: !!selectedLLCId && selectedLLCId !== "all",
    onSuccess: (data) => { if (data.length > 0 && !selectedAccount) setSelectedAccount(data[0].id); },
  });

  const { data: ledgerEntries = [], isLoading } = useQuery({
    queryKey: ["financial-ledger", selectedLLCId, selectedAccount, startDate, endDate],
    queryFn: () => base44.entities.FinancialLedger.filter({
      llc_id: selectedLLCId,
      bank_account_id: selectedAccount,
    }, "-start_date", 500),
    enabled: !!selectedLLCId && selectedLLCId !== "all" && !!selectedAccount,
  });

  const dateFiltered = useMemo(() =>
    ledgerEntries.filter(e => {
      if (!e.start_date) return true;
      return e.start_date >= startDate && e.start_date <= endDate;
    }),
    [ledgerEntries, startDate, endDate]
  );

  const clearedBalance = useMemo(() =>
    dateFiltered.filter(e => checked[e.id]).reduce((s, e) => s + (e.amount || 0), 0),
    [dateFiltered, checked]
  );

  const unclearedBalance = useMemo(() =>
    dateFiltered.filter(e => !checked[e.id]).reduce((s, e) => s + (e.amount || 0), 0),
    [dateFiltered, checked]
  );

  const statementBal = parseFloat(endingBalance) || 0;
  const difference = statementBal - clearedBalance;
  const isBalanced = Math.abs(difference) < 0.01;
  const checkedCount = Object.values(checked).filter(Boolean).length;

  const saveMutation = useMutation({
    mutationFn: () => base44.entities.BankReconciliation.create({
      llc_id: selectedLLCId,
      bank_account_id: selectedAccount,
      statement_start: startDate,
      statement_end: endDate,
      ending_balance: statementBal,
      status: "completed",
      notes: `Cleared ${checkedCount} of ${dateFiltered.length} transactions`,
    }),
    onSuccess: () => {
      toast({ title: "Reconciliation saved" });
      setChecked({});
      qc.invalidateQueries(["financial-ledger"]);
    },
  });

  if (selectedLLCId === "all") {
    return (
      <div>
        <PageHeader title="Bank Reconciliation" description="Match bank statement transactions against ledger entries" />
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
      <PageHeader title="Bank Reconciliation" description={`Reconcile ledger for ${currentLLC?.name || "selected LLC"}`} />

      {/* Tabs */}
      <div className="flex gap-2 mb-6 border-b">
        <button
          onClick={() => setActiveTab("ledger")}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "ledger"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Ledger Reconciliation
        </button>
        <button
          onClick={() => setActiveTab("bank-matching")}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "bank-matching"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Bank Matching
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === "bank-matching" && <BankMatchingTab selectedLLCId={selectedLLCId} />}
      {activeTab !== "bank-matching" && (
        <>
      {/* Config */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <Label className="text-xs mb-1 block">Bank Account</Label>
              <Select value={selectedAccount} onValueChange={setSelectedAccount}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select account" /></SelectTrigger>
                <SelectContent>
                  {accounts.map(a => <SelectItem key={a.id} value={a.id}>{a.account_name} ···{a.account_last4}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs mb-1 block">Statement Start</Label>
              <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="h-8 text-xs" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Statement End</Label>
              <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="h-8 text-xs" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Ending Balance ($)</Label>
              <Input type="number" step="0.01" value={endingBalance} onChange={e => setEndingBalance(e.target.value)} placeholder="0.00" className="h-8 text-xs" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Balance Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        {[
          { label: "Statement Balance", amount: statementBal, color: "text-primary" },
          { label: "Cleared Balance",   amount: clearedBalance, color: "text-emerald-600" },
          { label: "Uncleared Balance", amount: unclearedBalance, color: "text-muted-foreground" },
          { label: "Difference",        amount: difference,    color: isBalanced ? "text-emerald-600" : "text-red-600" },
        ].map(c => (
          <Card key={c.label} className={isBalanced && c.label === "Difference" ? "border-emerald-300" : c.label === "Difference" && !isBalanced ? "border-red-300" : ""}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <div className="flex items-center gap-2 mt-1">
                <p className={`text-xl font-bold ${c.color}`}>{formatCurrency(c.amount)}</p>
                {c.label === "Difference" && (isBalanced ? <CheckCircle className="w-4 h-4 text-emerald-500" /> : <XCircle className="w-4 h-4 text-red-500" />)}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Transaction Table */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm">Transactions ({checkedCount} of {dateFiltered.length} cleared)</CardTitle>
            <Button size="sm" disabled={!isBalanced || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              Save Reconciliation
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"></TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dateFiltered.map(entry => (
                  <TableRow key={entry.id} className={checked[entry.id] ? "bg-emerald-50" : ""}>
                    <TableCell>
                      <button onClick={() => setChecked(p => ({ ...p, [entry.id]: !p[entry.id] }))}>
                        {checked[entry.id]
                          ? <CheckSquare className="w-4 h-4 text-emerald-600" />
                          : <Square className="w-4 h-4 text-muted-foreground" />
                        }
                      </button>
                    </TableCell>
                    <TableCell className="text-xs">{safeFormat(entry.start_date)}</TableCell>
                    <TableCell className="text-xs">{entry.transaction_type || "—"}</TableCell>
                    <TableCell className="text-xs">{entry.reference || "—"}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{formatCurrency(entry.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
        </Card>
        </>
        )}
        </div>
        );
        }

        export default function FinanceReconciliation() {
  return <FinanceWrapper><ReconciliationInner /></FinanceWrapper>;
}