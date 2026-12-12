import React, { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { getHomeScorecards, getMyReports } from "@/lib/myReportsApi";
import {
  ALL_HOMES, NO_ROWS_TEXT, NO_SCORECARDS_TEXT, SECTION_TITLES, facilityArg, fmtMinutes, homeLabel,
  myReportsWeekOptions, sectionOf, weekRangeText,
} from "@/lib/myReports";
import { KINDS, describeKind, fmtScore } from "../report/reportLogic";
import WeekPicker from "../report/WeekPicker";

function Section({ title, testId, children }) {
  return (
    <section className="rounded-lg border p-3" data-testid={testId}>
      <h3 className="text-base font-semibold mb-2">{title}</h3>
      {children}
    </section>
  );
}

const Note = ({ children, testId }) => <p className="text-sm text-muted-foreground" data-testid={testId}>{children}</p>;

function TasksSection({ report }) {
  const s = sectionOf(report, "tasks");
  return (
    <Section title={SECTION_TITLES.tasks} testId="my-reports-tasks">
      {s.state === "not_tracked" && <Note testId="tasks-not-tracked">{s.note}</Note>}
      {s.state === "none" && <Note testId="tasks-none">{s.note || NO_ROWS_TEXT.tasks}</Note>}
      {s.state === "rows" && (
        <ul className="divide-y">
          {s.rows.map((r) => (
            <li key={r.ref_id} className="py-2" data-testid="task-row">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-medium">{r.title}</span>
                <Badge variant="outline">{r.outcome}</Badge>
                <span className="text-xs text-red-700">{r.days_late} work day{Number(r.days_late) === 1 ? "" : "s"} late</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {r.home_number ? `#${r.home_number} ${r.home_name || ""}`.trim() : "No home"} · {r.detail}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function VisitsOverSection({ report }) {
  const s = sectionOf(report, "visits_over");
  return (
    <Section title={SECTION_TITLES.visits_over} testId="my-reports-visits-over">
      {s.state === "not_tracked" && <Note testId="visits-over-not-tracked">{s.note}</Note>}
      {s.state === "none" && <Note testId="visits-over-none">{s.note || NO_ROWS_TEXT.visits_over}</Note>}
      {s.state === "rows" && (
        <ul className="divide-y">
          {s.rows.map((r) => (
            <li key={r.ref_id} className="py-2" data-testid="visit-over-row">
              <div className="text-sm font-medium">#{r.home_number} {r.home_name} · {r.visit_date}</div>
              <div className="text-xs">{r.detail}</div>
              <div className="text-xs text-muted-foreground">Reason: {r.reason}</div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function VisitMinutesSection({ report }) {
  const m = report && report.visit_minutes;
  const s = sectionOf(report, "visit_minutes");
  return (
    <Section title={SECTION_TITLES.visit_minutes} testId="my-reports-visit-minutes">
      {s.state === "not_tracked" && <Note testId="visit-minutes-not-tracked">{s.note}</Note>}
      {s.state === "none" && <Note testId="visit-minutes-none">{s.note}</Note>}
      {s.state === "rows" && m && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="visit-minutes-total">
            <span>Visits counted: <b>{m.visits_counted}</b></span>
            <span>Time stayed: <b>{fmtMinutes(m.stayed_minutes)}</b></span>
            <span>Time allowed: <b>{fmtMinutes(m.allowed_minutes)}</b></span>
            {Number(m.visits_not_counted) > 0 && (
              <span className="text-muted-foreground">Not counted (no check-out, or minutes not reliable): {m.visits_not_counted}</span>
            )}
          </div>
          {Array.isArray(m.homes) && m.homes.length > 0 && (
            <ul className="divide-y">
              {m.homes.map((h) => (
                <li key={h.facility_id} className="py-1 text-sm" data-testid="visit-minutes-home">
                  #{h.home_number} {h.home_name}: {h.visits} visit{Number(h.visits) === 1 ? "" : "s"}, stayed {fmtMinutes(h.stayed_minutes)} of {fmtMinutes(h.allowed_minutes)} allowed
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

/** The Scorecard section always draws: with cards, with none, or when they could not be read. Read only. */
function ScorecardSection({ homes, week, enabled }) {
  const [state, setState] = useState({ loading: true, error: "", byHome: [] });
  const key = homes.map((h) => h.facility_id).join(",");
  useEffect(() => {
    let alive = true;
    if (!enabled || !week) { setState({ loading: true, error: "", byHome: [] }); return () => { alive = false; }; }
    setState({ loading: true, error: "", byHome: [] });
    Promise.all(homes.map((h) => getHomeScorecards(h.facility_id, week).then((r) => ({ home: h, res: r })))).then((all) => {
      if (!alive) return;
      const bad = all.find((x) => !x.res.ok);
      setState({
        loading: false,
        error: bad ? bad.res.error : "",
        byHome: all.map((x) => ({ home: x.home, cards: x.res.ok && Array.isArray(x.res.scorecards) ? x.res.scorecards : [] })),
      });
    });
    return () => { alive = false; };
  }, [key, week, enabled]);

  const anyCards = state.byHome.some((x) => x.cards.length > 0);
  return (
    <Section title="Scorecards" testId="my-reports-scorecards">
      {state.loading && <Note testId="scorecards-loading">Loading scorecards…</Note>}
      {!state.loading && state.error && <Note testId="scorecards-error">{state.error}</Note>}
      {!state.loading && !state.error && !anyCards && <Note testId="scorecards-none">{NO_SCORECARDS_TEXT}</Note>}
      {!state.loading && !state.error && anyCards && state.byHome.filter((x) => x.cards.length > 0).map(({ home, cards }) => (
        <div key={home.facility_id} className="py-1" data-testid={`scorecards-home-${home.facility_id}`}>
          <div className="text-sm font-medium">{homeLabel(home)}</div>
          {KINDS.map((k) => {
            const card = cards.find((c) => c.kind === k.key);
            const d = describeKind(card);
            return (
              <div key={k.key} className="text-sm py-0.5" data-testid={`scorecard-${k.key}`}>
                <span className="font-medium">{k.label}</span>{" "}
                {!d.started ? <span className="text-muted-foreground">Not started this week</span> : (
                  <span>
                    <Badge variant="outline">{d.statusLabel}</Badge>{" "}
                    Computed <b>{fmtScore(d.computed)}</b> · Overseer <b>{fmtScore(d.overseer)}</b> · Gap <b>{fmtScore(d.gap)}</b>
                    {d.late && <span className="text-red-700"> · {d.late}</span>}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </Section>
  );
}

/**
 * My Reports (stage 1): the overseer's own weekly view inside the care-home page's Reports tab. Read only; every row comes from the
 * database function overseer_my_reports(), which returns only her own homes. Props: { facilityId } = the home the page is showing.
 * Mounted by CareHomeDetail only for the overseer while page_open.my_reports is 'true'.
 */
export default function MyReports({ facilityId = null }) {
  const [week, setWeek] = useState(null);       // null = this week (the database answers with its own current week)
  const [homeChoice, setHomeChoice] = useState(facilityId || ALL_HOMES);
  const [includeTest, setIncludeTest] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ loading: true, error: "", report: null });

  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: "" }));
    getMyReports({ weekStart: week, facilityId: facilityArg(homeChoice), includeTest }).then((res) => {
      if (!alive) return;
      if (!res.ok) setState({ loading: false, error: res.error, report: null });
      else setState({ loading: false, error: "", report: res });
    });
    return () => { alive = false; };
  }, [week, homeChoice, includeTest, attempt]);

  const report = state.report;
  const homes = useMemo(() => (Array.isArray(report?.homes) ? report.homes : []), [report]);
  const options = useMemo(() => myReportsWeekOptions(report?.start_week), [report?.start_week]);
  const shownWeek = report?.week_start || week || options[0];
  const scorecardHomes = homeChoice === ALL_HOMES ? homes : homes.filter((h) => h.facility_id === homeChoice);

  return (
    <div className="space-y-3" data-testid="my-reports">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold mr-2">My Reports</h2>
        <WeekPicker week={shownWeek} options={options} onChange={(w) => setWeek(w)} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Home" className="border rounded-md px-2 py-1 text-sm bg-background" data-testid="home-select"
          value={homeChoice} onChange={(e) => setHomeChoice(e.target.value)}
        >
          <option value={ALL_HOMES}>All my homes</option>
          {homes.map((h) => <option key={h.facility_id} value={h.facility_id}>{homeLabel(h)}</option>)}
        </select>
        <label className="text-sm flex items-center gap-1">
          <input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} data-testid="include-test" />
          Show the test home
        </label>
        <span className="text-xs text-muted-foreground" data-testid="week-range">{weekRangeText(shownWeek)}</span>
      </div>

      {state.loading && <p className="text-sm text-muted-foreground" data-testid="my-reports-loading">Loading this week…</p>}
      {!state.loading && state.error && (
        <div className="rounded-md border p-3 text-sm text-muted-foreground" data-testid="my-reports-error">
          <p>{state.error}</p>
          <button type="button" className="underline mt-1" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}
      {!state.loading && !state.error && report && (
        <>
          <TasksSection report={report} />
          <VisitsOverSection report={report} />
          <VisitMinutesSection report={report} />
          <ScorecardSection homes={scorecardHomes} week={report.week_start} enabled />
        </>
      )}
    </div>
  );
}
