import React, { useEffect, useState } from "react";
import { getScorecard } from "@/lib/overseerReportApi";
import { itemRows } from "./reportLogic";

/** Item table and notes for one scorecard. Read only. Loads when first shown. */
export default function ScorecardDetail({ scorecardId }) {
  const [state, setState] = useState({ loading: true, error: "", data: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ loading: true, error: "", data: null });
    getScorecard(scorecardId).then((res) => {
      if (!alive) return;
      if (!res.ok) setState({ loading: false, error: res.error, data: null });
      else setState({ loading: false, error: "", data: res });
    });
    return () => { alive = false; };
  }, [scorecardId, attempt]);

  if (state.loading) return <p className="text-sm text-muted-foreground" data-testid="detail-loading">Loading the answers…</p>;
  if (state.error) {
    return (
      <div className="text-sm text-muted-foreground" data-testid="detail-error">
        <p>{state.error}</p>
        <button type="button" className="underline mt-1" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </div>
    );
  }

  const rows = itemRows(state.data.answers);
  const notes = state.data.scorecard?.notes;
  return (
    <div className="space-y-3" data-testid="detail">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No answers have been saved on this scorecard yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="item-table">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3 font-medium">Item</th>
                <th className="py-1 pr-3 font-medium">Computed</th>
                <th className="py-1 pr-3 font-medium">Overseer rating</th>
                <th className="py-1 pr-3 font-medium">Overseer status</th>
                <th className="py-1 font-medium">Reason for the difference</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.code} className="border-t align-top" data-testid={`item-${r.code}`}>
                  <td className="py-2 pr-3">
                    <div>{r.label}</div>
                    {r.sourceLabels.length > 0 && (
                      <div className="text-xs text-muted-foreground">Computed from: {r.sourceLabels.join("; ")}</div>
                    )}
                  </td>
                  <td className="py-2 pr-3" data-col="computed">{r.computed || "—"}</td>
                  <td className="py-2 pr-3" data-col="rating">{r.rating ?? "—"}</td>
                  <td className="py-2 pr-3" data-col="status">{r.ratingOnly ? "Rating only" : r.status || "—"}</td>
                  <td className="py-2 whitespace-pre-wrap break-words" data-col="reason">{r.reason || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <div className="text-xs font-medium text-muted-foreground mb-1">Notes</div>
        <div className="rounded-md border bg-muted/30 p-2 text-sm whitespace-pre-wrap break-words min-h-[2.5rem]" data-testid="notes">
          {notes ? notes : <span className="text-muted-foreground">No notes.</span>}
        </div>
      </div>
    </div>
  );
}
