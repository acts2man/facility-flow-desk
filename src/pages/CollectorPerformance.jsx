import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Tooltip as UiTooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import { LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { Trophy, DollarSign, Target, CheckCircle, Clock, AlarmClock, Info, CalendarClock } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useCollectionsPerformance } from "@/hooks/useCollectionsPerformance";
import {
  PERIODS,
  periodRange,
  weeklySeries,
  outcomeSlices,
  pastCadenceTotals,
  agingRows,
  agingPastDueTotals,
  formatDayLabel,
  UNATTRIBUTED,
  UNATTRIBUTED_NOTE,
} from "@/lib/collectionsPerformance";
import { agingBucketBadgeClass } from "@/lib/collectionsAging";

/**
 * Collections > Performance.
 *
 * EVERY FIGURE ON THIS SCREEN COMES FROM ONE POSTGRES CALL —
 * `get_collections_performance(p_start, p_end, p_llc)`. Nothing is summed here.
 *
 * The previous version pulled 2,000 cases and 5,000 efforts into the browser and
 * aggregated them by `collection_case.collector_id`, a column that is NULL on all
 * 338 case rows and is written by nothing in the system. Consequently Total
 * Recovered, Active Cases, Closed Cases and Outstanding Balance all read $0/0 on
 * every date range, against 142 genuinely active cases and $792,917 actually
 * outstanding, and the leaderboard could never populate at all.
 *
 * The leaderboard is now keyed on `collection_effort.performed_by` — a TEXT
 * display name, the only attribution the data carries. It deliberately has NO
 * "Total Recovered" or "Promise Kept %" column: there is no link from a payment
 * to the person who chased it, and an always-empty column reads as a broken
 * screen rather than as missing data.
 *
 * The "Collector" filter that used to sit next to Period and LLC is gone. It had
 * nothing to populate from, and scoping only the leaderboard table while every
 * other figure stayed company-wide would have invited exactly the misreading this
 * rewrite exists to remove.
 *
 * PAST DUE IS NOT "OUTSTANDING". The fourth tile reads `outstanding_balance`,
 * which the RPC now scopes to cases with an invoice actually past its due date.
 * The 24 cases sitting in the 'current' bucket — open balances whose invoices
 * have not come due — were inflating that tile by $138,539 (21%), which made it
 * impossible to tell whether collections was gaining ground. They are real money
 * and are still shown, as a muted companion line under the tile and as the last
 * row of the aging breakdown, but they are never added back into the headline.
 */

const money = (n) =>
  new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(n || 0);

const count = (n) => new Intl.NumberFormat("en-US").format(n || 0);

const rankLabel = (i) => ["🥇", "🥈", "🥉"][i] || `${i + 1}`;

export default function CollectorPerformance() {
  const [period, setPeriod] = useState("mtd");
  // The TEXT llc code ("LLC-0012") the RPC filters on, or "all".
  const [llcCode, setLlcCode] = useState("all");

  const today = todayLA();
  const range = useMemo(() => periodRange(period, today), [period, today]);

  const { performance, isLoading, error } = useCollectionsPerformance({
    start: range.start,
    end: range.end,
    llc: llcCode === "all" ? null : llcCode,
  });

  // LLCs supply the filter's LABELS.
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "collections-performance"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 10 * 60 * 1000,
  });

  const llcOptions = useMemo(
    () =>
      llcs
        .filter((l) => l.llc_id && l.name)
        .map((l) => ({ code: l.llc_id, name: l.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [llcs]
  );

  // An LLC always reads as its NAME. A code ("LLC-0012") is a database key and
  // is never shown; an unresolved code falls back to the all-LLCs wording rather
  // than leaking one.
  const scopeLabel =
    llcCode === "all" ? "all LLCs" : llcOptions.find((o) => o.code === llcCode)?.name || "all LLCs";

  // Rank counts ATTRIBUTED people only. "Unattributed" is a bucket, not a
  // person: letting it consume a medal would demote a real collector by a place.
  const leaderboardRows = useMemo(() => {
    let rank = 0;
    return performance.leaderboard.map((row) => {
      const unattributed = row.person === UNATTRIBUTED;
      return { ...row, unattributed, rank: unattributed ? null : rank++ };
    });
  }, [performance]);

  const weekly = useMemo(() => weeklySeries(performance), [performance]);
  const outcomes = useMemo(() => outcomeSlices(performance), [performance]);
  const cadenceTotals = useMemo(() => pastCadenceTotals(performance), [performance]);
  const aging = useMemo(() => agingRows(performance), [performance]);

  // 'current' is rendered as its own row, apart from the delinquency ladder —
  // it is not a further stage of aging, it is money that simply is not due yet.
  const pastDueAging = aging.filter((r) => !r.isCurrent);
  const currentAging = aging.find((r) => r.isCurrent) || null;
  const pastDueTotals = useMemo(() => agingPastDueTotals(performance), [performance]);

  const kpis = [
    { label: "Total Recovered", value: money(performance.total_recovered), icon: DollarSign, color: "text-green-600", bg: "bg-green-50",
      note: "Payments received after the case opened" },
    { label: "Active Cases", value: count(performance.active_cases), icon: Target, color: "text-blue-600", bg: "bg-blue-50" },
    { label: "Closed Cases", value: count(performance.closed_cases), icon: CheckCircle, color: "text-gray-600", bg: "bg-gray-100" },
    // PAST DUE ONLY. `outstanding_balance` excludes the 'current' bucket; the
    // not-yet-due money sits under it as sub-text and is never added in.
    { label: "Past due", value: money(performance.outstanding_balance), icon: Clock, color: "text-orange-600", bg: "bg-orange-50",
      note: "Balance on cases with an invoice past its due date",
      sub: `Not yet due: ${money(performance.not_yet_due_balance)} across ${count(performance.not_yet_due_cases)} ${
        performance.not_yet_due_cases === 1 ? "case" : "cases"
      }` },
  ];

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Trophy className="w-7 h-7 text-blue-600" /> Collections Performance
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Recovery, contact activity and cadence accountability for {scopeLabel}.
          </p>
        </div>

        {/* Filters */}
        <Card>
          <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Period</p>
              <Select value={period} onValueChange={setPeriod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PERIODS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">LLC</p>
              <Select value={llcCode} onValueChange={setLlcCode}>
                <SelectTrigger><SelectValue placeholder="All LLCs" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All LLCs</SelectItem>
                  {llcOptions.map((o) => (
                    <SelectItem key={o.code} value={o.code}>{o.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Date range</p>
              <div className="h-9 flex items-center px-3 border rounded-md bg-gray-50 text-sm text-gray-600">
                {formatDayLabel(range.start)} – {formatDayLabel(range.end, { withYear: true })}
              </div>
            </div>
          </CardContent>
        </Card>

        {error && (
          <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            Could not load collections performance: {error.message}
          </div>
        )}

        {/* KPIs — read straight off the RPC */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {kpis.map((c) => (
            <Card key={c.label}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{c.label}</p>
                    <p className={`text-2xl font-bold mt-1 break-words ${c.color}`}>
                      {isLoading ? "—" : c.value}
                    </p>
                    {c.note && <p className="text-[11px] text-gray-400 mt-1">{c.note}</p>}
                    {c.sub && !isLoading && (
                      <p className="text-[11px] text-gray-500 mt-2 pt-2 border-t border-gray-100 break-words">
                        {c.sub}
                      </p>
                    )}
                  </div>
                  <div className={`p-2 rounded-lg shrink-0 ${c.bg}`}>
                    <c.icon className={`w-5 h-5 ${c.color}`} />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Aging breakdown — what the "Past due" tile is made of.
            Past-due buckets run youngest → oldest; 'current' is rendered last
            and set apart, because it is not a further stage of delinquency. */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-gray-400" /> Aging Breakdown
            </CardTitle>
            <p className="text-xs text-gray-500">
              Open cases by how far past due they are. Not scoped to the selected period.
            </p>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {aging.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-10">
                {isLoading ? "Loading…" : "No open cases to age"}
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50">
                    <th className="text-left py-3 px-4 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">Bucket</th>
                    <th className="text-right py-3 px-4 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">Cases</th>
                    <th className="text-right py-3 px-4 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {pastDueAging.map((row) => (
                    <tr key={row.bucket} className="border-b border-gray-50 hover:bg-gray-50">
                      <td className="py-2.5 px-4">
                        <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${agingBucketBadgeClass(row.bucket)}`}>
                          {row.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-gray-900">{count(row.cases)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-gray-900">{money(row.balance)}</td>
                    </tr>
                  ))}
                  {pastDueAging.length > 0 && (
                    /* Column totals of the rows above — the past-due buckets only.
                       This is what the "Past due" tile reads; the 'current' row
                       below is deliberately outside it. */
                    <tr className="bg-orange-50/60 border-b border-gray-100">
                      <td className="py-2.5 px-4 text-xs font-semibold text-orange-800 uppercase tracking-wide">Past due total</td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-orange-900">
                        {count(pastDueTotals.cases)}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-bold text-orange-900">
                        {money(pastDueTotals.balance)}
                      </td>
                    </tr>
                  )}
                  {currentAging && (
                    /* Separated by a heavier rule and a neutral tone: this row is
                       money that has not come due, not the next rung of the ladder. */
                    <tr className="border-t-2 border-gray-200 bg-slate-50/60">
                      <td className="py-2.5 px-4">
                        <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${agingBucketBadgeClass(currentAging.bucket)}`}>
                          {currentAging.label}
                        </span>
                        <span className="ml-2 text-xs text-gray-500">not yet due</span>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-gray-600">{count(currentAging.cases)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-semibold text-gray-600">{money(currentAging.balance)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>

        {/* Past cadence — the accountability number, given KPI weight */}
        <Card className="border-amber-200 bg-amber-50/40">
          <CardContent className="p-5">
            <div className="flex flex-col lg:flex-row lg:items-start gap-6">
              <div className="lg:w-72 shrink-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-amber-800 uppercase tracking-wide">Past cadence</p>
                    <p className="text-2xl font-bold mt-1 text-amber-900">
                      {isLoading ? "—" : `${count(cadenceTotals.cases)} cases`}
                    </p>
                    <p className="text-lg font-semibold text-amber-800 break-words">
                      {isLoading ? "" : money(cadenceTotals.balance)}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-amber-100 shrink-0">
                    <AlarmClock className="w-5 h-5 text-amber-700" />
                  </div>
                </div>
                <p className="text-[11px] text-amber-800/80 mt-2">
                  Open cases that have gone longer than their track's cadence without contact, and the
                  balance sitting in them. Not scoped to the selected period — this is where the work is
                  today.
                </p>
              </div>

              <div className="flex-1 min-w-0">
                {performance.past_cadence.length === 0 ? (
                  <p className="text-sm text-amber-800/70 py-6">
                    {isLoading ? "Loading…" : "Nothing past cadence — every open case has been contacted inside its track's interval."}
                  </p>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-amber-200">
                        {["Track", "Cases", "Balance"].map((h, i) => (
                          <th
                            key={h}
                            className={`py-2 text-xs font-semibold text-amber-800 uppercase ${i === 0 ? "text-left" : "text-right"}`}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {performance.past_cadence.map((t) => (
                        <tr key={t.track} className="border-b border-amber-100 last:border-0">
                          <td className="py-2 font-medium text-amber-900">{t.track}</td>
                          <td className="py-2 text-right tabular-nums text-amber-900">{count(t.cases)}</td>
                          <td className="py-2 text-right tabular-nums font-semibold text-amber-900">{money(t.balance)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Weekly Recovery Trend</CardTitle>
              <p className="text-xs text-gray-500">Payments received after their case opened, by week.</p>
            </CardHeader>
            <CardContent>
              {weekly.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-12">
                  {isLoading ? "Loading…" : "No payments recovered in this period"}
                </p>
              ) : (
                <ResponsiveContainer width="100%" height={250}>
                  <LineChart data={weekly}>
                    <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                    <YAxis
                      tickFormatter={(v) => (v >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v}`)}
                      tick={{ fontSize: 11 }}
                      width={56}
                    />
                    <Tooltip formatter={(v) => money(v)} labelFormatter={(l) => `Week of ${l}`} />
                    <Line type="monotone" dataKey="amount" stroke="#10b981" strokeWidth={2} name="Recovered" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Contact Outcome Distribution</CardTitle>
              <p className="text-xs text-gray-500">
                {isLoading
                  ? " "
                  : `${count(performance.total_efforts)} efforts logged across ${count(performance.cases_touched)} cases.`}
              </p>
            </CardHeader>
            <CardContent>
              {outcomes.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-12">
                  {isLoading ? "Loading…" : "No contact efforts logged in this period"}
                </p>
              ) : (
                <ResponsiveContainer width="100%" height={250}>
                  <PieChart>
                    <Pie data={outcomes} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80}>
                      {outcomes.map((slice) => (
                        <Cell key={slice.key} fill={slice.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v, n) => [`${count(v)} efforts`, n]} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Leaderboard — keyed on collection_effort.performed_by */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              Collector Leaderboard
              <UiTooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex text-gray-400 cursor-help"><Info className="w-3.5 h-3.5" /></span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">
                  Ranked by contact efforts logged. Payments cannot be attributed to a person, so
                  recovery is reported company-wide only.
                </TooltipContent>
              </UiTooltip>
            </CardTitle>
            <p className="text-xs text-gray-500">Contact activity in the selected period, by the person who logged it.</p>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50">
                  <th className="text-left py-3 px-3 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">Rank</th>
                  <th className="text-left py-3 px-3 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">Person</th>
                  {["Efforts", "Cases touched", "Calls", "Emails", "Promises"].map((h) => (
                    <th key={h} className="text-right py-3 px-3 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {leaderboardRows.map(({ unattributed, rank, ...row }) => (
                    <tr
                      key={row.person}
                      className={`border-b border-gray-50 ${unattributed ? "bg-gray-50/60 text-gray-400" : "hover:bg-gray-50"}`}
                    >
                      <td className="py-3 px-3 text-lg">{unattributed ? "" : rankLabel(rank)}</td>
                      <td className="py-3 px-3">
                        {unattributed ? (
                          <UiTooltip>
                            <TooltipTrigger asChild>
                              <span className="italic cursor-help border-b border-dotted border-gray-300">
                                {row.person}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>{UNATTRIBUTED_NOTE}</TooltipContent>
                          </UiTooltip>
                        ) : (
                          <span className="font-medium text-gray-900">{row.person}</span>
                        )}
                      </td>
                      <td className={`py-3 px-3 text-right tabular-nums font-semibold ${unattributed ? "" : "text-gray-900"}`}>{count(row.efforts)}</td>
                      <td className="py-3 px-3 text-right tabular-nums">{count(row.cases_touched)}</td>
                      <td className="py-3 px-3 text-right tabular-nums">{count(row.calls)}</td>
                      <td className="py-3 px-3 text-right tabular-nums">{count(row.emails)}</td>
                      <td className="py-3 px-3 text-right tabular-nums">{count(row.promises)}</td>
                    </tr>
                ))}
                {leaderboardRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-gray-400">
                      {isLoading ? "Loading…" : "No contact efforts logged in this period"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
    </TooltipProvider>
  );
}
