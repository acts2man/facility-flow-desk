import React, { useEffect, useState } from "react";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import { rulesPublic } from "@/lib/overseerScorecardApi";
import { KINDS, mondayOf, previousMonday, shortDate } from "@/lib/overseerScorecardView";
import KindScorecard from "./KindScorecard";

/** Props: facilityId (string|null), isPractice. S10 mounts this only when page_open.scorecard is true. */
export default function ScorecardPage({ facilityId = null, isPractice = false }) {
  const [rules, setRules] = useState(null);
  const [kind, setKind] = useState(KINDS[0].id);
  const [visited, setVisited] = useState({ [KINDS[0].id]: true });
  // Two weeks are offered: this week, and last week so a scorecard that was missed can still be started late. The server decides what a late
  // scorecard counts for; nothing here does.
  const thisWeek = mondayOf(todayLA());
  const [weekChoice, setWeekChoice] = useState("this");
  const weekStart = weekChoice === "last" ? previousMonday(thisWeek) : thisWeek;

  useEffect(() => {
    let live = true;
    (async () => { const r = await rulesPublic(); if (live) setRules(r?.ok ? r.rules : {}); })();
    return () => { live = false; };
  }, []);

  function pick(k) { setKind(k); setVisited((v) => ({ ...v, [k]: true })); }

  return (
    <div className="space-y-4 p-1" data-testid="scorecard-page">
      {isPractice && <PracticeBanner />}
      <div className="grid grid-cols-2 gap-2" data-testid="week-choice">
        {[["this", `This week (${shortDate(thisWeek)})`], ["last", `Last week, late (${shortDate(previousMonday(thisWeek))})`]].map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={weekChoice === id}
            data-testid={`week-${id}`}
            onClick={() => setWeekChoice(id)}
            className={`min-h-11 rounded-md px-2 text-sm ${weekChoice === id ? "border-2 border-primary font-semibold" : "border text-muted-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tablist" className="grid grid-cols-3 gap-2">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            role="tab"
            aria-selected={kind === k.id}
            data-testid={`tab-${k.id}`}
            onClick={() => pick(k.id)}
            className={`h-11 rounded-md text-sm font-medium ${kind === k.id ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
          >
            {k.label}
          </button>
        ))}
      </div>
      {rules === null ? null : KINDS.filter((k) => visited[k.id]).map((k) => (
        <div key={`${k.id}-${weekStart}`} hidden={kind !== k.id}>
          <KindScorecard kind={k.id} facilityId={facilityId} isPractice={isPractice} weekStart={weekStart} rules={rules} />
        </div>
      ))}
    </div>
  );
}
