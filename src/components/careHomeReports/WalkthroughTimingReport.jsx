import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Download, Loader2 } from "lucide-react";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import {
  walkthroughTimingRpcArgs, walkthroughTimingQueryKey, visitsForHome, summarizeByWeek, reasonTally, interruptionRows,
  toWalkthroughTimingExport, minutesText, kindLabel, clockTime, shortDay, DEFAULT_WEEKS,
} from "@/lib/walkthroughTiming";

// Walkthrough timing - read-only. Every fact comes from public.walkthrough_timing_report(); this screen counts what came
// back for the 8 weeks ending on the week the Care Home Reports page picked. The Home picker only narrows the visits.
export default function WalkthroughTimingReport({ week, homeNumber = null, homeLabel = "" }) {
  const { data, isLoading, error } = useQuery({
    queryKey: walkthroughTimingQueryKey(week),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("walkthrough_timing_report", walkthroughTimingRpcArgs(week));
      if (error) throw error;
      return data || {};
    },
  });

  const steps = data?.steps || [];
  const visits = useMemo(() => visitsForHome(data, homeNumber), [data, homeNumber]);
  const weekly = useMemo(() => summarizeByWeek(visits, steps), [visits, steps]);
  const reasons = useMemo(() => reasonTally(visits), [visits]);
  const ints = useMemo(() => interruptionRows(visits), [visits]);

  const scope = homeNumber ? (homeLabel || `Home #${homeNumber}`) : "All Homes";
  const range = data?.first_week ? `${shortDay(data.first_week)} to the week of ${shortDay(data.last_week)}` : "";

  const doExport = (fn) => {
    const { headers, rows } = toWalkthroughTimingExport(weekly, steps);
    fn({ filename: `walkthrough-timing-${data?.last_week || week}${homeNumber ? `-home-${homeNumber}` : ""}`,
      title: `Walkthrough timing - ${range} - ${scope}`, headers, rows });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Walkthrough timing</h2>
        <p className="text-sm text-gray-500 mt-1">
          Every guided visit, week by week: minutes on site, visits over time, and each pause and stop with its reason and minutes.
          Practice visits and the test home are left out.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <p className="text-sm text-gray-600" data-testid="walkthrough-timing-scope">
          {DEFAULT_WEEKS} weeks{range ? `: ${range}` : ""} · {scope}
        </p>
        <div className="flex gap-2 ml-auto">
          <Button variant="outline" className="gap-2" disabled={!weekly.length} onClick={() => doExport(exportCSV)}><Download className="w-4 h-4" /> CSV</Button>
          <Button variant="outline" className="gap-2" disabled={!weekly.length} onClick={() => doExport(exportXLSX)}><Download className="w-4 h-4" /> Excel</Button>
          <Button variant="outline" className="gap-2" disabled={!weekly.length} onClick={() => doExport(exportPDF)}><Download className="w-4 h-4" /> PDF</Button>
        </div>
      </div>

      {error && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3" data-testid="walkthrough-timing-error">
          The report could not be loaded. {error.message}
        </p>
      )}
      {!error && isLoading && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading...</p>}

      {!error && !isLoading && (
        <>
          {data?.tracked_since && (
            <p className="text-xs text-gray-500" data-testid="walkthrough-timing-since">
              Guided visits have been recorded since {shortDay(data.tracked_since)}{data.enforced === false ? " (time limits are not being enforced yet)" : ""}. Weeks before that show nothing.
            </p>
          )}
          {visits.length === 0 ? (
            <p className="text-sm text-gray-500" data-testid="walkthrough-timing-empty">No guided visits in these weeks{homeNumber ? " at this home" : ""}.</p>
          ) : (
            <>
              <Card data-testid="walkthrough-timing-weekly">
                <CardHeader className="pb-2"><CardTitle className="text-base">Week by week</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="text-left text-gray-500">
                        <th className="py-1 pr-3 font-medium">Overseer</th>
                        <th className="py-1 pr-3 font-medium">Week of</th>
                        <th className="py-1 pr-3 font-medium">Visits</th>
                        <th className="py-1 pr-3 font-medium">Avg on site</th>
                        <th className="py-1 pr-3 font-medium">Over time</th>
                        <th className="py-1 pr-3 font-medium">Pauses</th>
                        <th className="py-1 pr-3 font-medium">Stops</th>
                        {steps.map((s) => <th key={s.step_no} className="py-1 pr-3 font-medium">{s.title}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {weekly.map((r) => (
                        <tr key={`${r.overseer_id}-${r.week_start}`} className="border-t border-gray-50">
                          <td className="py-1 pr-3 whitespace-nowrap">{r.overseer_name}</td>
                          <td className="py-1 pr-3 whitespace-nowrap">{shortDay(r.week_start)}</td>
                          <td className="py-1 pr-3">{r.visits}{r.checked_out < r.visits ? ` (${r.visits - r.checked_out} not checked out)` : ""}</td>
                          <td className="py-1 pr-3 whitespace-nowrap">{minutesText(r.active_avg)}</td>
                          <td className={`py-1 pr-3 ${r.over ? "text-amber-800 font-medium" : ""}`}>{r.over}</td>
                          <td className="py-1 pr-3 whitespace-nowrap">{r.pauses}{r.pauses ? ` · ${minutesText(r.pause_minutes)}` : ""}</td>
                          <td className="py-1 pr-3 whitespace-nowrap">{r.stops}{r.stops ? ` · ${minutesText(r.stop_minutes)}` : ""}</td>
                          {steps.map((s) => <td key={s.step_no} className="py-1 pr-3 whitespace-nowrap">{minutesText(r.step_avg?.[s.step_no])}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="text-[11px] text-gray-400 mt-2">On site = active minutes (stops taken out, the first 60 minutes of pauses excused). Step columns are average minutes per visit.</p>
                </CardContent>
              </Card>

              <Card data-testid="walkthrough-timing-reasons">
                <CardHeader className="pb-2"><CardTitle className="text-base">Reasons given</CardTitle></CardHeader>
                <CardContent>
                  {reasons.length === 0 ? <p className="text-sm text-gray-500">No pauses, stops or over-time visits.</p> : (
                    <table className="min-w-full text-xs">
                      <thead><tr className="text-left text-gray-500"><th className="py-1 pr-3 font-medium">What</th><th className="py-1 pr-3 font-medium">Reason</th><th className="py-1 pr-3 font-medium">Times</th><th className="py-1 pr-3 font-medium">Minutes</th></tr></thead>
                      <tbody>
                        {reasons.map((r) => (
                          <tr key={`${r.kind}-${r.reason}`} className="border-t border-gray-50">
                            <td className="py-1 pr-3">{kindLabel(r.kind)}</td><td className="py-1 pr-3">{r.reason}</td>
                            <td className="py-1 pr-3">{r.count}</td><td className="py-1 pr-3">{r.kind === "over" ? "-" : minutesText(r.minutes)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="walkthrough-timing-interruptions">
                <CardHeader className="pb-2"><CardTitle className="text-base">Every pause and stop</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                  {ints.length === 0 ? <p className="text-sm text-gray-500">No pauses or stops.</p> : (
                    <table className="min-w-full text-xs">
                      <thead>
                        <tr className="text-left text-gray-500">
                          <th className="py-1 pr-3 font-medium">Day</th><th className="py-1 pr-3 font-medium">Overseer</th><th className="py-1 pr-3 font-medium">Home</th>
                          <th className="py-1 pr-3 font-medium">What</th><th className="py-1 pr-3 font-medium">Reason</th><th className="py-1 pr-3 font-medium">From</th>
                          <th className="py-1 pr-3 font-medium">To</th><th className="py-1 pr-3 font-medium">Minutes</th><th className="py-1 pr-3 font-medium">Photos</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ints.map((i, k) => (
                          <tr key={k} className="border-t border-gray-50 align-top">
                            <td className="py-1 pr-3 whitespace-nowrap">{shortDay(i.visit_date)}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{i.overseer_name}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">#{i.home_number} {i.home_name}</td>
                            <td className="py-1 pr-3">{kindLabel(i.kind)}{i.makeup_task ? " (make-up task)" : ""}</td>
                            <td className="py-1 pr-3">{i.reason}{i.reason_text ? <span className="text-gray-500"> - {i.reason_text}</span> : null}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{clockTime(i.started_at)}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{i.open ? <span className="text-amber-800">still open</span> : clockTime(i.ended_at)}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{minutesText(i.minutes)}</td>
                            <td className="py-1 pr-3 whitespace-nowrap">{[i.start_photo ? "start" : null, i.end_photo ? "end" : null].filter(Boolean).join(", ") || "none"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
