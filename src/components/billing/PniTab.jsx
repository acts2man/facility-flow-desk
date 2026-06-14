import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { format, parseISO } from "date-fns";
import { Wallet, ArrowDownCircle, ArrowUpCircle, ExternalLink, Loader2 } from "lucide-react";
import PniTransactionDialog from "./PniTransactionDialog";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function fmtDate(d) {
  if (!d) return "—";
  try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d; }
}

/**
 * PNI (personal-needs / resident trust) ledger tab. Per-resident account of
 * deposits (money in) and purchases (money out, with receipts). Completely
 * decoupled from invoices/payments/credits — reads/writes only PniTransaction.
 */
export default function PniTab({ residentId, resident }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState("deposit");

  const { data: transactions = [], isLoading } = useQuery({
    queryKey: ["pni-transactions", residentId],
    queryFn: () => base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date"),
    enabled: !!residentId,
  });

  const { totalDeposited, totalSpent, balance } = useMemo(() => {
    let dep = 0, spent = 0;
    for (const t of transactions) {
      const amt = Number(t.amount) || 0;
      if (t.txn_type === "deposit") dep += amt;
      else if (t.txn_type === "purchase") spent += amt;
    }
    return { totalDeposited: dep, totalSpent: spent, balance: dep - spent };
  }, [transactions]);

  // Running balance: compute oldest→newest, then display newest-first.
  const rows = useMemo(() => {
    const oldestFirst = [...transactions].reverse();
    let run = 0;
    const balById = {};
    for (const t of oldestFirst) {
      const amt = Number(t.amount) || 0;
      run += t.txn_type === "deposit" ? amt : -amt;
      balById[t.id] = run;
    }
    return transactions.map(t => ({ ...t, runningBalance: balById[t.id] }));
  }, [transactions]);

  const openDeposit = () => { setDialogMode("deposit"); setDialogOpen(true); };
  const openPurchase = () => { setDialogMode("purchase"); setDialogOpen(true); };

  return (
    <div className="space-y-4">
      {/* Balance card + actions */}
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Wallet className="w-4 h-4 text-indigo-600" />
                PNI Balance
              </CardTitle>
              <p className="text-3xl font-bold mt-1">{USD.format(balance)}</p>
              <p className="text-xs text-muted-foreground mt-1">
                <span className="text-emerald-600 font-medium">Total deposited: {USD.format(totalDeposited)}</span>
                <span className="mx-2">·</span>
                <span className="text-rose-600 font-medium">Total spent: {USD.format(totalSpent)}</span>
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={openDeposit} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                <ArrowDownCircle className="w-3.5 h-3.5 mr-1.5" />Add Deposit
              </Button>
              <Button size="sm" onClick={openPurchase} className="bg-rose-600 hover:bg-rose-700 text-white">
                <ArrowUpCircle className="w-3.5 h-3.5 mr-1.5" />Add Purchase
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" />Loading PNI activity...
            </div>
          ) : rows.length === 0 ? (
            <div className="text-center py-10">
              <p className="text-2xl font-bold">{USD.format(0)}</p>
              <p className="text-sm text-muted-foreground mt-1">No PNI activity yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Description</th>
                    <th className="py-2 pr-3 font-medium">Source / Reference</th>
                    <th className="py-2 pr-3 font-medium text-right">Amount</th>
                    <th className="py-2 pr-3 font-medium text-right">Balance</th>
                    <th className="py-2 font-medium">Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(t => {
                    const isDeposit = t.txn_type === "deposit";
                    const amt = Number(t.amount) || 0;
                    return (
                      <tr key={t.id} className="border-b last:border-0 align-top">
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(t.transaction_date)}</td>
                        <td className="py-2 pr-3">
                          {isDeposit ? (
                            <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">Deposit</Badge>
                          ) : (
                            <Badge variant="outline" className="text-xs bg-rose-50 text-rose-700 border-rose-200">Purchase</Badge>
                          )}
                        </td>
                        <td className="py-2 pr-3">{t.description || "—"}</td>
                        <td className="py-2 pr-3 text-muted-foreground">
                          {isDeposit
                            ? [t.source_name, t.reference_number ? `#${t.reference_number}` : null].filter(Boolean).join(" · ") || "—"
                            : "—"}
                        </td>
                        <td className={`py-2 pr-3 text-right font-medium whitespace-nowrap ${isDeposit ? "text-emerald-600" : "text-rose-600"}`}>
                          {isDeposit ? "+" : "−"}{USD.format(amt)}
                        </td>
                        <td className="py-2 pr-3 text-right whitespace-nowrap">{USD.format(t.runningBalance ?? 0)}</td>
                        <td className="py-2">
                          {t.receipt_url ? (
                            <a
                              href={t.receipt_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline text-xs"
                            >
                              <ExternalLink className="w-3 h-3" />{isDeposit ? "Check" : "Receipt"}
                            </a>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <PniTransactionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mode={dialogMode}
        residentId={residentId}
      />
    </div>
  );
}
