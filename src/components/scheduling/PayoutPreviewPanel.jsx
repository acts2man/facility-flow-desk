import React, { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { MultiSelect } from "@/components/ui/multi-select";
import { getPayoutPreview } from "@/lib/schedulingData";
import { exportCSV } from "@/lib/reportExporters";
import { workedAtLlc } from "@/lib/schedulingValidation";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const prettyMethod = (m) =>
  m ? m.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—";

// worked_at is "H23 (LLC-0001)" or a ", "-joined list when a worker covered more
// than one home for the same paying LLC. Split into individual home tokens for
// the Home filter (FIX 5) — a row matches when ANY of its homes is selected.
function homeTokens(workedAt) {
  return String(workedAt || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// FIX 6 — day_source drives a per-row badge. 'schedule' means NO timecard exists
// behind the day: it is a projection, not a payable amount, so it reads as a
// warning; 'mixed' is part-confirmed; 'timecard' is fully confirmed.
const DAY_SOURCE_META = {
  timecard: {
    label: "Confirmed",
    cls: "bg-green-100 text-green-800 border-green-300 dark:bg-green-950 dark:text-green-300",
  },
  schedule: {
    label: "Projected",
    cls: "bg-amber-100 text-amber-800 border-amber-400 dark:bg-amber-950 dark:text-amber-300",
  },
  mixed: {
    label: "Mixed",
    cls: "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300",
  },
};

function DaySourceBadge({ source }) {
  const meta = DAY_SOURCE_META[source] || DAY_SOURCE_META.schedule;
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.cls}`}>
      {meta.label}
    </span>
  );
}

/**
 * Payout preview (step 6). Renders get_period_payout_preview() grouped by
 * paying LLC with per-LLC subtotals and a grand total, flags rate_missing rows,
 * badges paying-LLC overrides, and exports exactly this table to CSV.
 *
 * FIX 5 — multi-select LLC + Home filters; subtotals recalc to the selection.
 * FIX 6 — each row is badged by day_source and a header summary reports how many
 *          days are timecard-confirmed vs projected from the schedule.
 */
export default function PayoutPreviewPanel({ period, llcLabelFor = (x) => x }) {
  const enabled = !!period?.period_start && !!period?.period_end;
  const q = useQuery({
    queryKey: ["sched-payout", period?.period_start, period?.period_end],
    queryFn: () => getPayoutPreview(period.period_start, period.period_end),
    enabled,
  });

  const rows = q.data || [];

  // ── Filters (FIX 5) ─────────────────────────────────────────────────────────
  const [llcSel, setLlcSel] = useState([]);   // selected paying_llc codes; [] = all
  const [homeSel, setHomeSel] = useState([]); // selected home tokens; [] = all
  // Reset the filters whenever the period changes so a stale selection can't hide
  // the new period's rows.
  useEffect(() => { setLlcSel([]); setHomeSel([]); }, [period?.period_start, period?.period_end]);

  const llcOptions = useMemo(() => {
    const seen = new Map();
    rows.forEach((r) => { if (r.paying_llc && !seen.has(r.paying_llc)) seen.set(r.paying_llc, llcLabelFor(r.paying_llc)); });
    return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows, llcLabelFor]);

  const homeOptions = useMemo(() => {
    const seen = new Set();
    rows.forEach((r) => homeTokens(r.worked_at).forEach((t) => seen.add(t)));
    return Array.from(seen).sort().map((t) => ({ value: t, label: t }));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const llcSet = new Set(llcSel);
    const homeSet = new Set(homeSel);
    return rows.filter((r) => {
      if (llcSet.size && !llcSet.has(r.paying_llc)) return false;
      if (homeSet.size && !homeTokens(r.worked_at).some((t) => homeSet.has(t))) return false;
      return true;
    });
  }, [rows, llcSel, homeSel]);

  const filtersActive = llcSel.length > 0 || homeSel.length > 0;

  // Group filtered rows by paying_llc, preserving first-seen order. Subtotals and
  // the grand total are computed from the FILTERED set (FIX 5).
  const groups = useMemo(() => {
    const map = new Map();
    filteredRows.forEach((r) => {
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
  }, [filteredRows, llcLabelFor]);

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

  // FIX 6 — day-confirmation summary over the filtered rows. Days are bucketed by
  // the row's day_source; a fully-projected preview (no approved timecards)
  // reports 0 confirmed, which is exactly the signal that was missing.
  const dayStats = useMemo(() => {
    const s = { total: 0, confirmed: 0, projected: 0, mixed: 0 };
    filteredRows.forEach((r) => {
      const d = Number(r.days) || 0;
      s.total += d;
      if (r.day_source === "timecard") s.confirmed += d;
      else if (r.day_source === "mixed") s.mixed += d;
      else s.projected += d;
    });
    return s;
  }, [filteredRows]);

  const missingCount = filteredRows.filter((r) => r.rate_missing).length;

  const handleExport = () => {
    const headers = [
      "Paying LLC", "Worker", "Worked At", "Days", "Day Source", "Rate",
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
          (DAY_SOURCE_META[r.day_source]?.label || r.day_source || ""),
          r.rate ?? "",
          Number(r.gross) || 0,
          Number(r.loan_deduction) || 0,
          Number(r.adjustments) || 0,
          Number(r.net_payout) || 0,
          prettyMethod(r.payment_method),
          r.rate_missing ? "NO PAY RATE" : "",
        ]);
      });
      out.push([`${g.label} subtotal`, "", "", "", "", "", g.subtotal.gross, g.subtotal.loan, g.subtotal.adj, g.subtotal.net, "", ""]);
    });
    out.push(["GRAND TOTAL", "", "", "", "", "", grand.gross, grand.loan, grand.adj, grand.net, "", ""]);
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

  const pctConfirmed = dayStats.total ? Math.round((dayStats.confirmed / dayStats.total) * 100) : 0;

  return (
    <div className="space-y-3">
      {/* FIX 6 — confirmed-vs-projected summary. */}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border p-3 text-sm ${
          dayStats.total && dayStats.confirmed === 0
            ? "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
            : "border-border bg-muted/40"
        }`}
      >
        <span className="flex items-center gap-1.5 font-semibold">
          <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
          {dayStats.confirmed} of {dayStats.total} days confirmed by timecard
        </span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          {dayStats.projected} day{dayStats.projected === 1 ? "" : "s"} projected from schedule
          {dayStats.mixed > 0 ? ` · ${dayStats.mixed} mixed` : ""}
        </span>
        <span className="text-xs text-muted-foreground">({pctConfirmed}% confirmed)</span>
        {dayStats.total > 0 && dayStats.confirmed === 0 && (
          <span className="flex items-center gap-1 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            Projected only — no timecards behind these amounts.
          </span>
        )}
      </div>

      {/* FIX 5 — LLC + Home multi-select filters. */}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label className="text-xs">LLC</Label>
          <MultiSelect
            options={llcOptions}
            value={llcSel}
            onChange={setLlcSel}
            allLabel="All LLCs"
            className="w-[200px]"
          />
        </div>
        <div>
          <Label className="text-xs">Home</Label>
          <MultiSelect
            options={homeOptions}
            value={homeSel}
            onChange={setHomeSel}
            allLabel="All homes"
            className="w-[200px]"
          />
        </div>
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={() => { setLlcSel([]); setHomeSel([]); }}>
            Clear filters
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm text-muted-foreground">
          {filteredRows.length} worker{filteredRows.length === 1 ? "" : "s"}
          {filtersActive ? ` of ${rows.length}` : ""} · {filtersActive ? "filtered " : "grand "}total{" "}
          <span className="font-semibold text-foreground">{money(grand.net)}</span>
        </div>
        {missingCount > 0 && (
          <span className="flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
            <AlertTriangle className="h-3.5 w-3.5" />
            {missingCount} missing pay rate
          </span>
        )}
        <Button className="ml-auto" variant="outline" size="sm" onClick={handleExport} disabled={!filteredRows.length}>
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
              <th className="p-2">Source</th>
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
                  <td colSpan={10} className="p-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.label} <span className="font-normal normal-case">({g.llc})</span>
                  </td>
                </tr>
                {g.list.map((r, i) => {
                  const overridden = workedAtLlc(r.worked_at) && workedAtLlc(r.worked_at) !== r.paying_llc;
                  return (
                    <tr
                      key={`${r.out_staff_id || r.staff_id}-${i}`}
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
                      <td className="p-2"><DaySourceBadge source={r.day_source} /></td>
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
                  <td className="p-2" colSpan={5}>{g.label} subtotal</td>
                  <td className="p-2 text-right">{money(g.subtotal.gross)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.loan)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.adj)}</td>
                  <td className="p-2 text-right">{money(g.subtotal.net)}</td>
                  <td className="p-2" />
                </tr>
              </React.Fragment>
            ))}
            {filteredRows.length === 0 && (
              <tr>
                <td colSpan={10} className="p-6 text-center text-muted-foreground">
                  {rows.length === 0 ? "No payout rows for this period." : "No rows match the current filters."}
                </td>
              </tr>
            )}
          </tbody>
          {filteredRows.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/60 font-semibold">
                <td className="p-2" colSpan={5}>Grand total</td>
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
