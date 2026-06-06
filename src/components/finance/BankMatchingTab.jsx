import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, subDays } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { AlertCircle, CheckCircle2, AlertTriangle, Download } from "lucide-react";
import { formatCurrency, safeFormat } from "@/lib/financeUtils";
import { useToast } from "@/components/ui/use-toast";

export default function BankMatchingTab({ selectedLLCId }) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const today = format(new Date(), "yyyy-MM-dd");
  const thirtyAgo = format(subDays(new Date(), 30), "yyyy-MM-dd");

  const [startDate, setStartDate] = useState(thirtyAgo);
  const [endDate, setEndDate] = useState(today);
  const [periodLocked, setPeriodLocked] = useState(false);

  // Fetch bank transactions
  const { data: bankTransactions = [] } = useQuery({
    queryKey: ["bank-feed-transactions", selectedLLCId, startDate, endDate],
    queryFn: () => base44.entities.BankFeedTransaction.filter({
      llc_id: selectedLLCId,
      transaction_date: { $gte: startDate, $lte: endDate },
    }),
    enabled: !!selectedLLCId,
  });

  // Fetch GL transactions
  const { data: glTransactions = [] } = useQuery({
    queryKey: ["gl-transactions", selectedLLCId, startDate, endDate],
    queryFn: () => base44.entities.GeneralLedgerTransaction.filter({
      llc_id: selectedLLCId,
      transaction_date: { $gte: startDate, $lte: endDate },
    }),
    enabled: !!selectedLLCId,
  });

  // Auto-match logic: amount exact match or within 1 day
  const { bankMatched, bankUnmatched, glMatched, glUnmatched } = useMemo(() => {
    const matched = new Set();
    const unmatched = new Set();

    for (const bank of bankTransactions) {
      let found = false;
      for (const gl of glTransactions) {
        // Exact amount match OR within 0.01 cents
        if (Math.abs(bank.amount - gl.amount) < 0.01) {
          // Same day OR within 1 day
          const bankDate = new Date(bank.transaction_date);
          const glDate = new Date(gl.transaction_date);
          const dayDiff = Math.abs((bankDate - glDate) / (1000 * 60 * 60 * 24));
          if (dayDiff <= 1) {
            matched.add(bank.id);
            matched.add(gl.id);
            found = true;
            break;
          }
        }
      }
      if (!found) unmatched.add(bank.id);
    }

    // Find unmatched GL transactions
    for (const gl of glTransactions) {
      if (!matched.has(gl.id)) unmatched.add(gl.id);
    }

    return {
      bankMatched: bankTransactions.filter(b => matched.has(b.id)),
      bankUnmatched: bankTransactions.filter(b => unmatched.has(b.id)),
      glMatched: glTransactions.filter(g => matched.has(g.id)),
      glUnmatched: glTransactions.filter(g => unmatched.has(g.id)),
    };
  }, [bankTransactions, glTransactions]);

  const bankBalance = bankTransactions.reduce((s, t) => s + t.amount, 0);
  const glBalance = glTransactions.reduce((s, t) => s + t.amount, 0);
  const difference = bankBalance - glBalance;
  const isBalanced = Math.abs(difference) < 0.01;

  const autoMatchMutation = useMutation({
    mutationFn: async () => {
      // Mark matched transactions in DB
      for (const bank of bankMatched) {
        await base44.entities.BankFeedTransaction.update(bank.id, { matched: true });
      }
      for (const gl of glMatched) {
        await base44.entities.GeneralLedgerTransaction.update(gl.id, { matched: true });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-feed-transactions"] });
      qc.invalidateQueries({ queryKey: ["gl-transactions"] });
      toast({ title: "Auto-match complete", description: `${bankMatched.length + glMatched.length} transactions matched` });
    },
  });

  const lockMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.BankReconciliation.create({
        llc_id: selectedLLCId,
        statement_start: startDate,
        statement_end: endDate,
        status: "completed",
        notes: `Period locked: ${bankMatched.length} bank, ${glMatched.length} GL matched`,
      });
      setPeriodLocked(true);
    },
    onSuccess: () => {
      toast({ title: "Period locked", description: "This reconciliation period has been locked" });
    },
  });

  const handleExport = () => {
    const data = [
      ["BANK MATCHING RECONCILIATION", `${startDate} to ${endDate}`],
      [],
      ["SUMMARY"],
      ["Bank Balance", formatCurrency(bankBalance)],
      ["GL Balance", formatCurrency(glBalance)],
      ["Difference", formatCurrency(difference)],
      ["Status", isBalanced ? "✓ BALANCED" : "✗ OUT OF BALANCE"],
      [],
      ["MATCHED ITEMS", bankMatched.length + glMatched.length],
      [],
      ["UNMATCHED BANK TRANSACTIONS", bankUnmatched.length],
      ...bankUnmatched.map(t => [t.transaction_date, t.vendor_name, formatCurrency(t.amount)]),
      [],
      ["UNMATCHED GL TRANSACTIONS", glUnmatched.length],
      ...glUnmatched.map(t => [t.transaction_date, t.description, formatCurrency(t.amount)]),
    ];
    const csv = data.map(row => row.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bank-reconciliation-${startDate}-to-${endDate}.csv`;
    a.click();
  };

  return (
    <div className="space-y-6">
      {/* Summary Bar */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: "Bank Balance", amount: bankBalance, color: "text-blue-600" },
          { label: "GL Balance", amount: glBalance, color: "text-purple-600" },
          { label: "Difference", amount: difference, color: isBalanced ? "text-emerald-600" : "text-red-600" },
          { label: "Unmatched", count: bankUnmatched.length + glUnmatched.length, color: "text-amber-600" },
        ].map(item => (
          <Card key={item.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{item.label}</p>
              <p className={`text-lg font-bold mt-1 ${item.color}`}>
                {item.amount !== undefined ? formatCurrency(item.amount) : item.count}
              </p>
              {item.label === "Difference" && (
                <div className="mt-1">{isBalanced ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <AlertTriangle className="w-4 h-4 text-red-600" />}</div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Controls */}
      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <Label className="text-xs mb-1 block">Start Date</Label>
              <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} disabled={periodLocked} className="h-8 text-xs" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">End Date</Label>
              <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} disabled={periodLocked} className="h-8 text-xs" />
            </div>
            <div className="flex items-end gap-2">
              <Button size="sm" onClick={() => autoMatchMutation.mutate()} disabled={autoMatchMutation.isPending || periodLocked}>
                Auto-Match All
              </Button>
            </div>
            <div className="flex items-end gap-2">
              <Button size="sm" variant="outline" onClick={handleExport} className="gap-1">
                <Download className="w-3.5 h-3.5" />CSV
              </Button>
              <Button size="sm" onClick={() => lockMutation.mutate()} disabled={!isBalanced || lockMutation.isPending || periodLocked}>
                {periodLocked ? "✓ Locked" : "Lock Period"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Two-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Bank Transactions */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Bank Transactions ({bankMatched.length + bankUnmatched.length})</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Vendor</TableHead>
                    <TableHead className="text-right text-xs">Amount</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bankMatched.map(t => (
                    <TableRow key={t.id} className="bg-emerald-50">
                      <TableCell className="text-xs">{safeFormat(t.transaction_date)}</TableCell>
                      <TableCell className="text-xs">{t.vendor_name}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCurrency(t.amount)}</TableCell>
                      <TableCell><Badge className="text-xs bg-emerald-100 text-emerald-700">✓ Matched</Badge></TableCell>
                    </TableRow>
                  ))}
                  {bankUnmatched.map(t => (
                    <TableRow key={t.id} className="bg-yellow-50">
                      <TableCell className="text-xs">{safeFormat(t.transaction_date)}</TableCell>
                      <TableCell className="text-xs">{t.vendor_name}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCurrency(t.amount)}</TableCell>
                      <TableCell>
                        <Badge className="text-xs bg-yellow-100 text-yellow-700 flex items-center gap-1">
                          <AlertCircle className="w-3 h-3" />Unmatched
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        {/* GL Transactions */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">GL Transactions ({glMatched.length + glUnmatched.length})</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Date</TableHead>
                    <TableHead className="text-xs">Description</TableHead>
                    <TableHead className="text-right text-xs">Amount</TableHead>
                    <TableHead className="text-xs">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {glMatched.map(t => (
                    <TableRow key={t.id} className="bg-emerald-50">
                      <TableCell className="text-xs">{safeFormat(t.transaction_date)}</TableCell>
                      <TableCell className="text-xs">{t.description}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCurrency(t.amount)}</TableCell>
                      <TableCell><Badge className="text-xs bg-emerald-100 text-emerald-700">✓ Matched</Badge></TableCell>
                    </TableRow>
                  ))}
                  {glUnmatched.map(t => (
                    <TableRow key={t.id} className="bg-yellow-50">
                      <TableCell className="text-xs">{safeFormat(t.transaction_date)}</TableCell>
                      <TableCell className="text-xs">{t.description}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{formatCurrency(t.amount)}</TableCell>
                      <TableCell>
                        <Badge className="text-xs bg-yellow-100 text-yellow-700 flex items-center gap-1">
                          <AlertCircle className="w-3 h-3" />Unmatched
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}