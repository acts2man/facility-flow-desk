import React, { useEffect, useState } from "react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { getWeekOverview } from "@/lib/overseerReportApi";
import HomeCard from "./HomeCard";
import { addDays, currentWeekStart, fmtWeek, weekOptions } from "./reportLogic";

function ReportBody() {
  const [options] = useState(() => weekOptions(12));
  const [week, setWeek] = useState(() => currentWeekStart());
  const [state, setState] = useState({ loading: true, error: "", homes: [] });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ loading: true, error: "", homes: [] });
    getWeekOverview(week).then((res) => {
      if (!alive) return;
      if (!res.ok) setState({ loading: false, error: res.error, homes: [] });
      else setState({ loading: false, error: "", homes: Array.isArray(res.homes) ? res.homes : [] });
    });
    return () => { alive = false; };
  }, [week, attempt]);

  const shown = options.includes(week) ? options : [week, ...options];
  const newest = options[0];

  return (
    <div className="space-y-3" data-testid="leadership-report">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold mr-2">Scorecards by week</h2>
        <button
          type="button" className="text-sm underline" data-testid="week-prev"
          onClick={() => setWeek(addDays(week, -7))}
        >Earlier week</button>
        <select
          aria-label="Week" className="border rounded-md px-2 py-1 text-sm bg-background"
          value={week} onChange={(e) => setWeek(e.target.value)} data-testid="week-select"
        >
          {shown.map((w) => <option key={w} value={w}>{fmtWeek(w)}</option>)}
        </select>
        <button
          type="button" className="text-sm underline disabled:opacity-40 disabled:no-underline" data-testid="week-next"
          disabled={week >= newest} onClick={() => setWeek(addDays(week, 7))}
        >Later week</button>
      </div>

      {state.loading && <p className="text-sm text-muted-foreground" data-testid="report-loading">Loading this week…</p>}
      {!state.loading && state.error && (
        <div className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="report-error">
          <p>{state.error}</p>
          <button type="button" className="underline mt-1" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}
      {!state.loading && !state.error && state.homes.length === 0 && (
        <p className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="report-empty">
          No homes to show for this week yet.
        </p>
      )}
      {!state.loading && !state.error && state.homes.map((h) => <HomeCard key={h.facility_id} home={h} />)}
    </div>
  );
}

/** Leadership-only, read-only weekly view of the three scorecards for every home. S10 mounts it behind page_open.report. */
export default function LeadershipReport() {
  const { loading, access } = useOverseerAccess();
  if (loading || !access || access.is_leadership !== true) return null;
  return <ReportBody />;
}
