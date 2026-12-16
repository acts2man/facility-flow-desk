import React, { useEffect, useState } from "react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { getWeekOverview } from "@/lib/overseerReportApi";
import HomeCard from "./HomeCard";
import WeekPicker from "./WeekPicker";
import { currentWeekStart, weekOptions } from "./reportLogic";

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


  return (
    <div className="space-y-3" data-testid="leadership-report">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold mr-2">Scorecards by week</h2>
        <WeekPicker week={week} options={options} onChange={setWeek} />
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
