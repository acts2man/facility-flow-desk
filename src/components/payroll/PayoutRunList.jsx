import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle, ChevronRight, Clock, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { getPayoutRuns } from "@/lib/payoutRunsData";
import { payoutKeys } from "@/lib/payoutQueries";
import {
  payoutRunStateLabel,
  payoutRunNextActionLabel,
  isRunStarted,
} from "@/lib/payoutRunState";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// One badge tone per state, so the list reads at a glance: nothing started is
// neutral, in-flight is amber/blue, settled is green.
const STATE_TONE = {
  draft: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200",
  approved: "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950 dark:text-blue-300",
  paid: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300",
  closed: "bg-emerald-600 text-white border-emerald-700",
};

function StateBadge({ status }) {
  const tone = STATE_TONE[status] || "bg-muted text-muted-foreground border-border";
  return (
    <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${tone}`}>
      {payoutRunStateLabel(status)}
    </span>
  );
}

/**
 * The per-company run list for one pay period. Each row is one payout run: the
 * company (BY NAME — never a bare LLC code), where the run has got to, the
 * draft or locked amount, and how many workers still have no payment recorded.
 *
 * Unconfirmed days are surfaced as a COUNT and nothing more. They do not block
 * the run and they do not change the payout math — whether a scheduled but
 * unconfirmed day should pay at all is a separate decision.
 */
export default function PayoutRunList({ period, llcLabelFor = (x) => x, onOpen }) {
  const enabled = !!period?.period_start && !!period?.period_end;
  const q = useQuery({
    queryKey: payoutKeys.runs(period?.period_start, period?.period_end),
    queryFn: () => getPayoutRuns(period.period_start, period.period_end),
    enabled,
  });

  const rows = useMemo(() => q.data || [], [q.data]);

  const totals = useMemo(() => {
    return rows.reduce(
      (acc, r) => {
        acc.previewNet += Number(r.preview_net) || 0;
        acc.workers += Number(r.preview_workers) || 0;
        acc.unconfirmed += Number(r.unconfirmed_days) || 0;
        acc.unapproved += Number(r.unapproved_reports) || 0;
        acc.unassigned += Number(r.llc_unassigned_rows) || 0;
        if (isRunStarted(r.status)) acc.started += 1;
        if (r.status === "closed") acc.closed += 1;
        return acc;
      },
      { previewNet: 0, workers: 0, unconfirmed: 0, unapproved: 0, unassigned: 0, started: 0, closed: 0 },
    );
  }, [rows]);

  if (!enabled) return null;

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payout runs…
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load payout runs: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Period-wide counts. Advisory only — none of these block a run. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-muted/40 p-3 text-sm">
        <span className="font-semibold">
          {rows.length} compan{rows.length === 1 ? "y" : "ies"} · {totals.workers} worker
          {totals.workers === 1 ? "" : "s"} · {money(totals.previewNet)} drafted
        </span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          {totals.closed} of {rows.length} closed
        </span>
        {totals.unconfirmed > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <Clock className="h-4 w-4" />
            {totals.unconfirmed} day{totals.unconfirmed === 1 ? "" : "s"} not confirmed by a time report
          </span>
        )}
        {totals.unapproved > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <Clock className="h-4 w-4" />
            {totals.unapproved} time report{totals.unapproved === 1 ? "" : "s"} not approved (pending or rejected)
          </span>
        )}
        {totals.unassigned > 0 && (
          <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            {totals.unassigned} row{totals.unassigned === 1 ? "" : "s"} carrying money with no company set
          </span>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/60 text-left">
              <th className="p-2">Company</th>
              <th className="p-2">Run</th>
              <th className="p-2 text-right">Workers</th>
              <th className="p-2 text-right">Amount</th>
              <th className="p-2 text-right">Paid</th>
              <th className="p-2">Flags</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const started = isRunStarted(r.status);
              // Before a run exists the amount is the draft preview; once it is
              // built the batch's own locked total is the truth.
              const amount = started ? r.total_net : r.preview_net;
              const unconfirmed = Number(r.unconfirmed_days) || 0;
              const unassigned = Number(r.llc_unassigned_rows) || 0;
              return (
                <tr key={r.llc_id} className="border-t border-border hover:bg-muted/30">
                  <td className="p-2">
                    {/* Always the company NAME. llcLabelFor prefers the name the
                        company uses for itself; llc_name from the RPC is the
                        legal name and is the fallback. */}
                    <div className="font-medium">{llcLabelFor(r.llc_id) || r.llc_name}</div>
                    {r.approved_by_name && (
                      <div className="text-xs text-muted-foreground">
                        Approved by {r.approved_by_name}
                      </div>
                    )}
                    {r.closed_by_name && (
                      <div className="text-xs text-muted-foreground">
                        Closed by {r.closed_by_name}
                      </div>
                    )}
                  </td>
                  <td className="p-2"><StateBadge status={r.status} /></td>
                  <td className="p-2 text-right">{started ? r.entry_count : r.preview_workers}</td>
                  <td className="p-2 text-right font-medium">{money(amount)}</td>
                  <td className="p-2 text-right">
                    {started ? `${r.entries_paid} / ${r.entries_total}` : "—"}
                  </td>
                  <td className="p-2">
                    <div className="flex flex-wrap gap-1">
                      {unconfirmed > 0 && (
                        <Badge variant="secondary" className="text-[10px]">
                          {unconfirmed} unconfirmed day{unconfirmed === 1 ? "" : "s"}
                        </Badge>
                      )}
                      {unassigned > 0 && (
                        <Badge variant="secondary" className="text-[10px]">
                          {unassigned} no company set
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td className="p-2 text-right">
                    <Button variant="outline" size="sm" onClick={() => onOpen(r.llc_id)}>
                      {payoutRunNextActionLabel(r.status) || "View run"}
                      <ChevronRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted-foreground">
                  No payout activity for this pay period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
