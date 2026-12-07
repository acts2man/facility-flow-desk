import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download, Loader2 } from "lucide-react";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import { todayLA } from "@/lib/dateLA";
import {
  recentWeeks, overseerAccountabilityRpcArgs, overseerAccountabilityQueryKey, groupByOverseer, toOverseerAccountabilityExport,
  sectionStatusText, daysText, homeText, shortDate, weekRangeLabel, NOT_TRACKED_LABEL, SECTIONS,
} from "@/lib/overseerAccountability";

// Overseer accountability - read-only. Every rule lives in public.overseer_accountability_report(); this screen only
// picks the week and prints what came back. Exports use the same grouped rows that are on screen.
function SectionBlock({ section }) {
  const notTracked = section.state === "not_tracked";
  return (
    <div className="border-t border-gray-100 pt-3" data-testid={`section-${section.id}`} data-state={section.state}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h4 className="text-sm font-semibold text-gray-800">{section.label}</h4>
        {section.state === "rows" ? (
          <span className="text-xs font-medium text-amber-800">{sectionStatusText(section)}</span>
        ) : notTracked ? (
          <span className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5" data-testid="not-tracked">
            {sectionStatusText(section)}
          </span>
        ) : (
          <span className="text-xs text-gray-500">{sectionStatusText(section)}</span>
        )}
      </div>
      {section.state === "rows" && (
        <div className="mt-2 overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="text-left text-gray-500">
                <th className="py-1 pr-3 font-medium">Home</th>
                <th className="py-1 pr-3 font-medium">Item</th>
                <th className="py-1 pr-3 font-medium">{section.dateLabel}</th>
                {section.daysLabel && <th className="py-1 pr-3 font-medium">{section.daysLabel}</th>}
                {section.id === "tasks" && <th className="py-1 pr-3 font-medium">Bucket</th>}
                <th className="py-1 pr-3 font-medium">Outcome</th>
                {section.id !== "tasks" && <th className="py-1 pr-3 font-medium">Reason</th>}
                <th className="py-1 pr-3 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody>
              {section.items.map((r) => (
                <tr key={r.ref_id} className="border-t border-gray-50 align-top">
                  <td className="py-1 pr-3 whitespace-nowrap">{homeText(r)}</td>
                  <td className="py-1 pr-3">{r.item}</td>
                  <td className="py-1 pr-3 whitespace-nowrap">{shortDate(r.item_date)}</td>
                  {section.daysLabel && <td className="py-1 pr-3 whitespace-nowrap">{daysText(section.id, r.days)}</td>}
                  {section.id === "tasks" && <td className="py-1 pr-3 whitespace-nowrap">{r.bucket}</td>}
                  <td className="py-1 pr-3">{r.outcome}</td>
                  {section.id !== "tasks" && <td className="py-1 pr-3">{r.reason}</td>}
                  <td className="py-1 pr-3 text-gray-600">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function OverseerAccountabilityReport() {
  const weeks = useMemo(() => recentWeeks(todayLA()), []);
  const [week, setWeek] = useState(weeks[0].value);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: overseerAccountabilityQueryKey(week),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("overseer_accountability_report", overseerAccountabilityRpcArgs(week));
      if (error) throw error;
      return data || [];
    },
  });

  const groups = useMemo(() => groupByOverseer(rows), [rows]);
  const rangeText = weekRangeLabel(week);

  const doExport = (fn) => {
    const { headers, rows: body } = toOverseerAccountabilityExport(groups);
    fn({ filename: `overseer-accountability-${week}`, title: `Overseer accountability - week of ${rangeText}`, headers, rows: body });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Overseer accountability</h2>
        <p className="text-sm text-gray-500 mt-1">
          One block per Administrator Overseer, week by week. A section marked "{NOT_TRACKED_LABEL}" has no data yet; it is not a clean week.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-xs font-medium text-gray-500">Week</label>
          <Select value={week} onValueChange={setWeek}>
            <SelectTrigger className="w-72"><SelectValue /></SelectTrigger>
            <SelectContent>
              {weeks.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2 ml-auto">
          <Button variant="outline" className="gap-2" disabled={!groups.length} onClick={() => doExport(exportCSV)}><Download className="w-4 h-4" /> CSV</Button>
          <Button variant="outline" className="gap-2" disabled={!groups.length} onClick={() => doExport(exportXLSX)}><Download className="w-4 h-4" /> Excel</Button>
          <Button variant="outline" className="gap-2" disabled={!groups.length} onClick={() => doExport(exportPDF)}><Download className="w-4 h-4" /> PDF</Button>
        </div>
      </div>

      {error && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3" data-testid="overseer-accountability-error">
          The report could not be loaded. {error.message}
        </p>
      )}
      {!error && isLoading && (
        <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading...</p>
      )}
      {!error && !isLoading && groups.length === 0 && (
        <p className="text-sm text-gray-500" data-testid="overseer-accountability-no-overseers">
          No active Administrator Overseer was found, so nothing can be reported for this week.
        </p>
      )}

      {!error && !isLoading && groups.map((g) => (
        <Card key={g.id} data-testid="overseer-block">
          <CardHeader className="pb-2"><CardTitle className="text-base">{g.name}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {g.sections.map((s) => <SectionBlock key={s.id} section={s} />)}
          </CardContent>
        </Card>
      ))}
      <p className="text-xs text-gray-400">Sections: {SECTIONS.map((s) => s.label).join(" / ")}</p>
    </div>
  );
}
