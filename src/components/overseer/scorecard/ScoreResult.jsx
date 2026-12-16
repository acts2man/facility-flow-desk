import React from "react";
import { CheckCircle2 } from "lucide-react";
import { scoreLines, basisLabel, NO_WALKTHROUGH_SUBMITTED_NOTICE } from "@/lib/overseerScorecardView";

/** Shows the server's scores exactly as returned. Props: scores, rules, items (for rating-only labels). */
export default function ScoreResult({ scores, rules, items = [] }) {
  const label = basisLabel(rules, scores?.basis, scores?.computed);
  const names = Object.fromEntries(items.map((i) => [i.code, i.label]));
  return (
    <div className="space-y-3" data-testid="score-result">
      <div className="flex items-center gap-2 text-green-700 font-semibold"><CheckCircle2 className="h-5 w-5" /> Scorecard submitted</div>
      {label && <p data-testid="basis-label" className="text-sm text-muted-foreground">{label}</p>}
      <ul className="text-sm space-y-1">
        {scoreLines(scores).map(([k, v]) => <li key={k} data-testid={`score-${k}`}>{k}: {v}</li>)}
      </ul>
      {scores?.gap_flag && <p data-testid="gap-flag" className="text-sm text-amber-700">The gap is large enough to be flagged.</p>}
      {scores?.computed == null && <p data-testid="no-walkthrough" className="text-sm text-muted-foreground">{NO_WALKTHROUGH_SUBMITTED_NOTICE}</p>}
      {(scores?.rating_only || []).length > 0 && (
        <ul className="text-sm space-y-1">
          {scores.rating_only.map((r) => <li key={r.item_code}>{names[r.item_code] || r.item_code}: {r.rating}</li>)}
        </ul>
      )}
    </div>
  );
}
