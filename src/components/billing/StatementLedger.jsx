import React, { useMemo } from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const TYPE_COLORS = {
  invoice: "bg-blue-50 text-blue-700 border-blue-200",
  payment: "bg-emerald-50 text-emerald-700 border-emerald-200",
  returned: "bg-red-50 text-red-700 border-red-200",
  credit_memo: "bg-purple-50 text-purple-700 border-purple-200",
  write_off: "bg-red-50 text-red-700 border-red-200",
};

// Normalize type to clean display label
function getTypeLabel(row) {
  if (row.type === "invoice") return "Invoice";
  if (row.type === "payment") return "Payment";
  if (row.type === "returned") return "Returned";
  if (row.type === "credit_memo") return "Credit Memo (Applied)";
  if (row.type === "write_off") {
    return row.write_off_reason === "bad_debt" || row.credit_reason === "bad_debt_write_off"
      ? "Write-Off (Bad Debt)"
      : "Write-Off";
  }
  return row.type?.replace(/_/g, " ") || "—";
}

function safeDate(str) {
  if (!str) return null;
  try { return parseISO(str); } catch { return null; }
}

function fmtDate(dateStr) {
  const d = safeDate(dateStr);
  return d ? format(d, "MMM d, yyyy") : "—";
}

export default function StatementLedger({ rows, isLoading }) {
  const rowsWithBalance = useMemo(() => {
    let balance = 0;
    return rows.map(row => {
      balance += row.amount;
      return { ...row, runningBalance: balance };
    });
  }, [rows]);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex justify-center py-8">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  if (rowsWithBalance.length === 0) {
    return (
      <Card>
        <CardContent className="text-center py-8">
          <p className="text-sm text-muted-foreground">No transactions for selected filters.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Statement Ledger</CardTitle>
      </CardHeader>
      <CardContent className="p-0 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b bg-muted/30">
              <th className="text-left px-4 py-2 font-medium text-muted-foreground">Date</th>
              <th className="text-left px-4 py-2 font-medium text-muted-foreground">Type</th>
              <th className="text-left px-4 py-2 font-medium text-muted-foreground">Description</th>
              <th className="text-left px-4 py-2 font-medium text-muted-foreground">Reference</th>
              <th className="text-right px-4 py-2 font-medium text-muted-foreground">Charges</th>
              <th className="text-right px-4 py-2 font-medium text-muted-foreground">Payments</th>
              <th className="text-right px-4 py-2 font-medium text-muted-foreground">Balance</th>
            </tr>
          </thead>
          <tbody>
            {rowsWithBalance.map((row, i) => (
              <tr key={`${row.type}-${row.id}`} className={`border-b hover:bg-muted/20 transition-colors ${row.type === "returned" ? "opacity-70" : ""}`}>
                <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{fmtDate(row.date)}</td>
                <td className="px-4 py-2.5">
                  <Badge variant="outline" className={`text-xs ${TYPE_COLORS[row.type] || ""}`}>
                    {getTypeLabel(row)}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 max-w-xs truncate">{row.description}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{row.reference || "—"}</td>
                <td className="px-4 py-2.5 text-right font-mono">
                  {row.type === "invoice" ? `$${row.amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}` : "—"}
                </td>
                <td className={`px-4 py-2.5 text-right font-mono ${row.type === "returned" ? "text-red-500/80" : "text-emerald-600"}`}>
                  {row.type === "returned"
                    ? `−$${Math.abs(row.returnedAmount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`
                    : (row.type === "payment" || row.type === "credit_memo" || row.type === "write_off")
                      ? `$${Math.abs(row.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}`
                      : "—"}
                </td>
                <td className={`px-4 py-2.5 text-right font-mono font-semibold ${row.runningBalance > 0 ? "text-red-600" : "text-emerald-600"}`}>
                  ${Math.abs(row.runningBalance).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}