import React, { useEffect, useState } from "react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { getWeekOverview } from "@/lib/overseerReportApi";
import HomeCard from "./HomeCard";
import WeekPicker from "./WeekPicker";
import { currentWeekStart, homeCardFor, isExcludedHome, weekOptions } from "./reportLogic";

export const NO_SCORECARDS_FOR_HOME = "No scorecards for this home.";

function Body({ facilityId }) {
  const [options] = useState(() => weekOptions(12));
  const [week, setWeek] = useState(() => currentWeekStart());
  const [state, setState] = useState({ loading: true, error: "", home: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ loading: true, error: "", home: null });
    getWeekOverview(week).then((res) => {
      if (!alive) return;
      if (!res.ok) setState({ loading: false, error: res.error, home: null });
      else setState({ loading: false, error: "", home: homeCardFor(res.homes, facilityId) });
    });
    return () => { alive = false; };
  }, [week, facilityId, attempt]);

  return (
    <div className="space-y-3" data-testid="home-scorecards">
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
      {!state.loading && !state.error && !state.home && (
        <p className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="home-scorecards-none">{NO_SCORECARDS_FOR_HOME}</p>
      )}
      {!state.loading && !state.error && state.home && <HomeCard home={state.home} />}
    </div>
  );
}

/**
 * The read-only "Scorecards" tab of a care home page for leadership: that one home's three scorecards, week by week. Renders nothing
 * unless access.is_leadership is true (the page also hides the tab unless page_open.report is 'true'). The tester home (home 5) and a
 * missing home both answer "No scorecards for this home." without asking the database for the tester home at all.
 * Props: { facilityId, homeNumber }.
 */
export default function HomeScorecards({ facilityId, homeNumber = null }) {
  const { loading, access } = useOverseerAccess();
  if (loading || !access || access.is_leadership !== true) return null;
  if (!facilityId || isExcludedHome(homeNumber)) {
    return <p className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="home-scorecards-none">{NO_SCORECARDS_FOR_HOME}</p>;
  }
  return <Body facilityId={facilityId} />;
}
