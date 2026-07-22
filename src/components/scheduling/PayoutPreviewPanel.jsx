import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { getPayoutPreview } from "@/lib/schedulingData";
import { exportCSV } from "@/lib/reportExporters";
import { workedAtLlc } from "@/lib/schedulingValidation";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const prettyMethod = (m) =>
  m ? m.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—";

/**
 * Payout preview (step 6). Renders get_period_payout_preview() grouped by
 * paying LLC with per-LLC subtotals and a grand total, flags rate_missing rows,
 * badges paying-LLC overrides, and exports exactly this table to CSV.
 */
export default function PayoutPreviewPanel({ period, llcLabelFor = (x) => x }) {
  const enabled = !!period?.period_start && !!period?.period_end;
  const q = useQuery({
    queryKey: ["sched-payout", period?.period_start, period?.period_end],
    queryFn: () => getPayoutPreview(period.period_start, period.period_end),
    enabled,
  });

  const rows = q.data || [];

  // Group rows by paying_llc, preserving first-seen order.
  const groups = useMemo(() => {
    const map = new Map();
    rows.forEach((r) => {
      const key = r.paying_llc || "—";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    });
    const out = [];
    for (const [llc, list] of map.entries()) {
      const subtotal = list.reduce(
        (acc, r) => {
          acc.gross += Number(r.gross) || 0;
          acc.loan += Number(r.loan_deduction) || 0;
          acc.adj += Number(r.adjustments) || 0;
          acc.net += Number(r.net_payout) || 0;
          return acc;
        },
        { gross: 0, loan: 0, adj: 0, net: 0 },
      );
      out.push({ llc, label: llcLabelFor(llc), list, subtotal });
    }
    return out;
  }, [rows, llcLabelFor]);

  const grand = useMemo(
    () =>
      groups.reduce(
        (acc, g) => {
          acc.gross += g.subtotal.gross;
          acc.loan += g.subtotal.loan;
          acc.adj += g.subtotal.adj;
          acc.net += g.subtotal.net;
          return acc;
        },
        { gross: 0, loan: 0, adj: 0, net: 0 },
      ),
    [groups],
  );

  const missingCount = rows.filter((r) => r.rate_missing).length;

  const handleExport = () => {
    const headers = [
      "Paying LLC", "Worker", "Worked At", "Days", "Rate",
      "Gross", "Loan", "Adjustments", "Net", "Pay Method", "Flag",
    ];
    const out = [];
    groups.forEach((g) => {
      g.list.forEach((r) => {
        out.push([
          g.label,
          r.worker || "",
          r.worked_at || "",
          r.days ?? "",
          r.rate ?? "",
          Number(r.gross) || 0,
          Number(r.loan_deduction) || 0,
          Number(r.adjustments) || 0,
          Number(r.net_payout) || 0,
          prettyMethod(r.payment_method),
          r.rate_missing ? "NO PAY RATE" : "",
        ]);
      });
      out.push([`${g.label} subtotal`, "", "", "", "", g.subtotal.gross, g.subtotal.loan, g.subtotal.adj, g.subtotal.net, "", ""]);
    });
    out.push(["GRAND TOTAL", "", "", "", "", grand.gross, grand.loan, grand.adj, grand.net, "", ""]);
    exportCSV({
      filename: `payout_preview_${period.period_start}_to_${period.period_end}`,
      headers,
      rows: out,
    });
  };

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payout preview…
      </div>
    );
  }
  if (q.error) {
    console.error("[Scheduling] payout preview error", q.error);
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load payout preview: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm text-muted-foreground">
          {rows.length} worker{rows.length === 1 ? "" : "s"} · grand total{" "}
          <span className="font-semibold text-foreground">{money(grand.net)}</span>
        </div>
        {missingCount > 0 && (
          <span className="flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            {missingCount} missing pay rate
          </span>
        )}
        <Button className="ml-auto" variant="outline" size="sm" onClick={handleExport} disabled={!rows.length}>
          <Download className="mr-2 h-4 w-4" /> Export CSV
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/60 text-left">
              <th className="p-2">Worker</th>
              <th className="p-2">Worked At</th>
              <th className="p-2 text-right">Days</th>
              <th className="p-2 text-right">Rate</th>
              <th className="p-2 text-right">Gross</th>
              <th className="p-2 text-right">Loan</th>
              <th className="p-2 text-right">Adjustments</th>
              <th className="p-2 text-right">Net</th>
              <th className="p-2">Pay Method</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <React.Fragment key={g.llc}>
                <tr className="bg-muted/40">
                  <td colSpan={9} className="p-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.label} <span className="font-normal normal-case">({g.llc})</span>
                  </td>
                </tr>
                {g.list.map((r, i) => {
                  const overridden = workedAtLlc(r.worked_at) && workedAtLlc(r.worked_at) !== r.paying_llc;
                  return (
                    <tr
                      key={`${r.staff_id}-${i}`}
                      className={`border-t border-border ${r.rate_missing ? "bg-red-50 text-red-800" : ""}`}
                    >
                      <td className="p-2">
                        <div className="font-medium">{r.worker}</div>
                        {r.aka && <div className="text-xs text-muted-foreground">aka {r.aka}</div>}
                        {r.rate_missing && (
                          <div className="text-xs font-medium text-red-700">
                            No pay rate set — cannot pay
                          </div>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1">
                          {r.worked_at}
                          {overridden && (
                            <Badge variant="secondary" className="text-[10px]">
                              Paid by {llcLabelFor(r.paying_llc)}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="p-2 text-right">{r.days}</td>
                      <td className="p-2 text-right">{r.rate_missing ? "—" : money(r.rate)}</td>
                      <td className="p-2 text-right">{money(r.gross)}</td>
                      <td className="p-2 text-right">{money(r.loan_deduction)}</td>
                      <td className="p-2 text-right">{money(r.adjustments)}</td>
                      <td className="p-2 text-right font-medium">{money(r.net_payout)}</td>
                      <td className="p-2">{prettyMethod(r.payment_method)}</td>
                    </tr>
                  );
                })}
                <tr className="border-t border-border bg-muted/20 font-medium">
                  <td className="p-2" colSpan={4}>{g.label} subtotal</td>
                  <td className="p-2 text-right">{money(g.subtotal.gross)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.loan)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.adj)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.net)}</td>
                  <td className="p-2" />
                </tr>
              </React.Fragment>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  No payout rows for this period.
                </td>
              </tr>
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/60 font-semibold">
                <td className="p-2" colSpan={4}>Grand total</td>
                <td className="p-2 text-right">{money(grand.gross)}</td>
                <td className="p-2 text-right">{money(grand.loan)}</td>
                <td className="p-2 text-right">{money(grand.adj)}</td>
                <td className="p-2 text-right">{money(grand.net)}</td>
                <td className="p-2" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
