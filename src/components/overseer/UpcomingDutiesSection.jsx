// "Coming up" on the Administrator Overseer's Today tab: duties issued before their due day (walkthrough the Friday before,
// scorecards the day before) and not submitted yet. An ADDITION above her list of homes: if the call fails or the answer is not
// understood it draws nothing, and the rest of the Today screen is exactly what it was.
// Props: refreshKey (number) - bump it after she submits something so the list is read again.
import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as portalApi from "@/lib/overseerPortalApi";
import { overseerCanOpen } from "@/lib/overseerRoutes";
import { rhythmHomePath } from "@/lib/overseerTodayRhythm";
import { normalizeUpcoming, dueLine, startLine, homeLine, UPCOMING_HEADING } from "@/lib/overseerUpcomingDuties";

/** The drawing only, so it can be rendered from a fixture. */
export function UpcomingDutiesView({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <section className="space-y-2" data-testid="upcoming-duties">
      <h3 className="font-semibold text-sm">{UPCOMING_HEADING}</h3>
      {items.map((it) => {
        const to = rhythmHomePath(it.facility_id);
        const body = (
          <>
            <span className="block text-sm font-medium">
              {it.label} - {homeLine(it)}
              <span className={`ml-2 text-xs ${it.state === "due_today" ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>{dueLine(it)}</span>
            </span>
            <span className="block text-xs text-muted-foreground">{startLine(it)}</span>
          </>
        );
        const cls = "block rounded-xl border border-border bg-card px-4 py-2 min-h-[48px]";
        const key = `${it.duty}:${it.facility_id}:${it.week_start}`;
        return overseerCanOpen(to)
          ? <Link key={key} to={to} data-testid="upcoming-duty" className={`${cls} active:bg-accent/60`}>{body}</Link>
          : <div key={key} data-testid="upcoming-duty" className={cls}>{body}</div>;
      })}
    </section>
  );
}

// The API is read through the module at call time, so a screen test that mocks overseerPortalApi without this export gets an
// empty section (the failure is caught), not a crash.
export default function UpcomingDutiesSection({ refreshKey = 0, fetcher = null }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => (fetcher ? fetcher() : portalApi.overseerUpcomingDuties()))
      .then((r) => { if (live) setItems(normalizeUpcoming(r)); })
      .catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [refreshKey, fetcher]);
  return <UpcomingDutiesView items={items} />;
}
