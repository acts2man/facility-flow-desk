// Tuesday / Wednesday section for the Administrator Overseer's Today tab (phone first: one column, every tap target at least 48px).
// Props: refreshKey (number) - bump it after she submits a walkthrough so the ranking is read again.
//
// This is an ADDITION above the plain list of her homes, never a replacement: when the switch is off, the ranking call fails or is
// late, or the answer is not understood, it renders nothing and the Today screen is exactly what it was. It only DRAWS the order the
// database computed; it has no sort, no drag handle and no way to change the order.
import React from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { overseerCanOpen } from "@/lib/overseerRoutes";
import { useTodayRhythm } from "@/hooks/useTodayRhythm";
import {
  NEEDED_HEADING, TUESDAY_HEADING, WEDNESDAY_HEADING, MAR_LINE, WEDNESDAY_EMPTY, PLAIN_LIST_HEADING,
  rhythmHomeLabel, rhythmHomePath, issuesLine,
} from "@/lib/overseerTodayRhythm";

function HomeRow({ home, showIssues }) {
  const to = rhythmHomePath(home.facility_id);
  const inner = (
    <>
      <span className="flex-1 min-w-0">
        <span className="block truncate text-sm font-medium text-foreground">
          {home.rank != null && <span className="mr-2 text-xs font-semibold text-muted-foreground">{`Rank ${home.rank}`}</span>}
          {rhythmHomeLabel(home)}
        </span>
        {showIssues && <span className="block text-xs text-muted-foreground">{issuesLine(home)}</span>}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </>
  );
  const cls = "flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 min-h-[48px]";
  // Only a link she may open is a link (same route check as every overseer link); otherwise the home is still listed, as text.
  return overseerCanOpen(to)
    ? <Link to={to} data-testid="rhythm-home" className={`${cls} active:bg-accent/60`}>{inner}</Link>
    : <div data-testid="rhythm-home" className={cls}>{inner}</div>;
}

/** The drawing only (no data fetching), so it can be rendered from a fixture. */
export function TodayRhythmView({ rhythm }) {
  if (!rhythm) return null;
  return (
    <div className="space-y-4" data-testid="today-rhythm">
      <section className="space-y-2" aria-label={TUESDAY_HEADING}>
        <h2 className="text-base font-semibold text-foreground">{TUESDAY_HEADING}</h2>
        {rhythm.needed.length > 0 && (
          <div className="space-y-2" data-testid="rhythm-needed">
            <p className="text-sm font-semibold text-red-700">{NEEDED_HEADING}</p>
            {rhythm.needed.map((h) => <HomeRow key={h.facility_id} home={h} showIssues={false} />)}
          </div>
        )}
        {rhythm.mar_checks && <p className="text-sm font-medium text-foreground" data-testid="rhythm-mar">{MAR_LINE}</p>}
        {rhythm.priority.length > 0 && (
          <div className="space-y-2" data-testid="rhythm-priority">
            {rhythm.priority.map((h) => <HomeRow key={h.facility_id} home={h} showIssues />)}
          </div>
        )}
      </section>
      <section className="space-y-2" aria-label={WEDNESDAY_HEADING}>
        <h2 className="text-base font-semibold text-foreground">{WEDNESDAY_HEADING}</h2>
        {rhythm.wednesday.length === 0
          ? <p className="text-sm text-muted-foreground" data-testid="rhythm-wednesday-empty">{WEDNESDAY_EMPTY}</p>
          : <div className="space-y-2" data-testid="rhythm-wednesday">{rhythm.wednesday.map((h) => <HomeRow key={h.facility_id} home={h} showIssues />)}</div>}
      </section>
      <h2 className="text-base font-semibold text-foreground" data-testid="rhythm-plain-heading">{PLAIN_LIST_HEADING}</h2>
    </div>
  );
}

export default function TodayRhythmSection({ refreshKey = 0 }) {
  const { rhythm } = useTodayRhythm({ refreshKey });
  return <TodayRhythmView rhythm={rhythm} />;
}
