import React, { useState } from "react";
import { Badge } from "@/components/ui/badge";
import ScorecardDetail from "./ScorecardDetail";
import { BASIS_MONDAY_LABEL, KINDS, NO_WALKTHROUGH_NOTICE, anyFlagged, describeKind, fmtScore, homeTitle } from "./reportLogic";

function KindRow({ kind, card }) {
  const [open, setOpen] = useState(false);
  const d = describeKind(card);
  if (!d.started) {
    return (
      <div className="py-2 border-t first:border-t-0" data-testid={`kind-${kind.key}`} data-started="false">
        <span className="text-sm font-medium">{kind.label}</span>
        <span className="text-sm text-muted-foreground ml-2">Not started this week</span>
      </div>
    );
  }
  return (
    <div className="py-2 border-t first:border-t-0" data-testid={`kind-${kind.key}`} data-started="true" data-flagged={d.flagged ? "true" : "false"}>
      <button
        type="button" className="w-full text-left" aria-expanded={open}
        onClick={() => setOpen((o) => !o)} data-testid={`toggle-${kind.key}`}
      >
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-medium">{kind.label}</span>
          <Badge variant="outline">{d.statusLabel}</Badge>
          {d.flagged && (
            <Badge className="bg-amber-100 text-amber-900 border-amber-300" data-testid="gap-flag">Gap flagged</Badge>
          )}
          {d.late && <span className="text-xs text-red-700" data-testid="late-text">{d.late}</span>}
          <span className="text-xs text-muted-foreground">{open ? "Hide answers" : "Show answers"}</span>
        </span>
      </button>
      <div>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
          <span>Computed: <b>{fmtScore(d.computed)}</b></span>
          <span>Overseer: <b>{fmtScore(d.overseer)}</b></span>
          <span>Gap: <b>{fmtScore(d.gap)}</b></span>
          <span className="text-muted-foreground">{d.due}</span>
          {d.submittedAt && <span className="text-muted-foreground">Submitted {d.submittedAt}</span>}
        </div>
        {d.mondayBasis && <div className="text-xs text-muted-foreground mt-0.5">{BASIS_MONDAY_LABEL}</div>}
        {d.noWalkthrough && (
          <p className="text-xs text-muted-foreground mt-1" data-testid="no-walkthrough">{NO_WALKTHROUGH_NOTICE}</p>
        )}
      </div>
      {open && (
        <div className="mt-2 pl-1">
          <ScorecardDetail scorecardId={card.id} />
        </div>
      )}
    </div>
  );
}

export default function HomeCard({ home }) {
  const flagged = anyFlagged(home);
  return (
    <section
      className={`rounded-lg border p-3 ${flagged ? "border-amber-400 bg-amber-50/40" : ""}`}
      data-testid={`home-${home.facility_id}`} data-flagged={flagged ? "true" : "false"}
    >
      <h3 className="text-base font-semibold mb-1">{homeTitle(home)}</h3>
      {KINDS.map((k) => <KindRow key={k.key} kind={k} card={home.kinds?.[k.key]} />)}
    </section>
  );
}
