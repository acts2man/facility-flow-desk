import React, { useEffect, useState } from "react";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import { rulesPublic } from "@/lib/overseerScorecardApi";
import { KINDS, mondayOf } from "@/lib/overseerScorecardView";
import KindScorecard from "./KindScorecard";

/** Props: facilityId (string|null), isPractice. S10 mounts this only when page_open.scorecard is true. */
export default function ScorecardPage({ facilityId = null, isPractice = false }) {
  const [rules, setRules] = useState(null);
  const [kind, setKind] = useState(KINDS[0].id);
  const [visited, setVisited] = useState({ [KINDS[0].id]: true });
  const weekStart = mondayOf(todayLA());

  useEffect(() => {
    let live = true;
    (async () => { const r = await rulesPublic(); if (live) setRules(r?.ok ? r.rules : {}); })();
    return () => { live = false; };
  }, []);

  function pick(k) { setKind(k); setVisited((v) => ({ ...v, [k]: true })); }

  return (
    <div className="space-y-4 p-1" data-testid="scorecard-page">
      {isPractice && <PracticeBanner />}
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
        <div key={k.id} hidden={kind !== k.id}>
          <KindScorecard kind={k.id} facilityId={facilityId} isPractice={isPractice} weekStart={weekStart} rules={rules} />
        </div>
      ))}
    </div>
  );
}
