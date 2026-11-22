// Follow-up work the AI Developer uncovered but did not do. The list is the record: a follow-up is never deleted, and it
// is only closed by saying what was verified, so finishing an assessment or merging a pull request cannot make it vanish.
import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ClipboardList, ExternalLink, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  cancelFollowup, fetchFollowups, followupHandoff, reopenFollowup, resolveFollowup, wontDoFollowup,
} from "@/lib/aiDeveloperActivityApi";
import {
  followupCounts, followupStatusLabel, isFollowupOpen, PRIORITY_LABEL, sortFollowups, whyNotDispatchable,
} from "@/lib/aiDeveloperActivity";

const STATUS_TONE = {
  open: "bg-sky-50 text-sky-800 border-sky-200",
  blocked: "bg-amber-50 text-amber-900 border-amber-200",
  dispatched: "bg-indigo-50 text-indigo-800 border-indigo-200",
  in_progress: "bg-indigo-50 text-indigo-800 border-indigo-200",
  resolved: "bg-emerald-50 text-emerald-800 border-emerald-200",
  cancelled: "bg-slate-50 text-slate-600 border-slate-200",
  wont_do: "bg-slate-50 text-slate-600 border-slate-200",
};

function Row({ f, onDone }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState(null);     // 'resolve' | 'cancel' | 'wont_do' | 'reopen'
  const [note, setNote] = useState("");
  const [handoff, setHandoff] = useState(null);

  const act = useMutation({
    mutationFn: async () => {
      if (action === "resolve") return resolveFollowup(f.id, note);
      if (action === "cancel") return cancelFollowup(f.id, note);
      if (action === "wont_do") return wontDoFollowup(f.id, note);
      if (action === "reopen") return reopenFollowup(f.id, note);
      return null;
    },
    onSuccess: () => {
      setAction(null); setNote("");
      qc.invalidateQueries({ queryKey: ["ai-dev-followups"] });
      qc.invalidateQueries({ queryKey: ["ai-dev-activity"] });
      onDone?.();
    },
  });
  const why = whyNotDispatchable(f);

  return (
    <li className="border-b border-slate-100 py-2.5 last:border-0">
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium ${STATUS_TONE[f.status] || STATUS_TONE.open}`}>
          {followupStatusLabel(f.status)}
        </span>
        {f.protected_area && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
            <Lock className="h-3 w-3" />Protected
          </span>
        )}
        <span className="shrink-0 text-[11px] text-slate-500">{PRIORITY_LABEL[f.priority] || f.priority}</span>
        <button type="button" className="min-w-0 flex-1 text-left text-sm font-medium text-slate-900 hover:underline"
                onClick={() => setOpen((v) => !v)}>
          {f.title}
        </button>
        {f.ticket_number && (
          <Link to={`/support?ticket=${encodeURIComponent(f.ticket_number)}`} className="text-[11px] text-sky-700 underline underline-offset-2">
            {f.ticket_number}
          </Link>
        )}
        {f.pr_number && (
          <a href={f.pr_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[11px] text-sky-700 underline underline-offset-2">
            PR #{f.pr_number}<ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {open && (
        <div className="mt-2 space-y-2 rounded border border-slate-200 bg-slate-50/60 p-3 text-xs text-slate-700">
          <p><b>Problem.</b> {f.problem}</p>
          <p><b>Expected outcome.</b> {f.expected_outcome}</p>
          <p><b>Next action.</b> {f.next_action}</p>
          {(f.acceptance_criteria?.length > 0) && (
            <div><b>Acceptance criteria.</b>
              <ul className="ml-4 list-disc">{f.acceptance_criteria.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </div>
          )}
          {(f.dependencies?.length > 0) && (
            <div><b>Dependencies.</b>
              <ul className="ml-4 list-disc">{f.dependencies.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </div>
          )}
          {f.resolution_note && <p><b>Verified.</b> {f.resolution_note}</p>}
          {f.cancel_reason && <p><b>Cancelled because.</b> {f.cancel_reason}</p>}
          {f.decision_note && <p><b>Decision.</b> {f.decision_note}</p>}
          {why && <p className="text-amber-900">{why}</p>}

          {f.protected_area && (
            <div>
              <Button type="button" size="sm" variant="outline" className="h-7"
                      onClick={async () => setHandoff(await followupHandoff(f.id))}>
                Prepare the engineering handoff
              </Button>
              {handoff && (
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-white p-2 text-[11px]">
                  {handoff.handoff_text}
                </pre>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 pt-1">
            {isFollowupOpen(f) ? (
              <>
                <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setAction("resolve")}>Close as verified</Button>
                <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setAction("cancel")}>Cancel</Button>
                <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setAction("wont_do")}>Not doing this</Button>
              </>
            ) : (
              <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setAction("reopen")}>Reopen</Button>
            )}
          </div>

          {action && (
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium">
                {action === "resolve" ? "What did you verify? (required - this is what closing it means)"
                  : action === "cancel" ? "Why is it cancelled? (required)"
                  : action === "wont_do" ? "Record the decision (required)"
                  : "Why is it being reopened? (required)"}
              </label>
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex gap-1.5">
                <Button type="button" size="sm" className="h-7" disabled={act.isPending || note.trim().length < 5}
                        onClick={() => act.mutate()}>
                  {act.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}Save
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => { setAction(null); setNote(""); }}>Cancel</Button>
              </div>
              {act.isError && <p className="text-rose-700">{act.error?.message || "Could not save."}</p>}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function FollowupList() {
  const [showClosed, setShowClosed] = useState(false);
  const q = useQuery({ queryKey: ["ai-dev-followups"], queryFn: () => fetchFollowups(null), refetchInterval: 60_000 });
  const rows = useMemo(() => sortFollowups(Array.isArray(q.data) ? q.data : []), [q.data]);
  const counts = followupCounts(rows);
  const shown = showClosed ? rows : rows.filter(isFollowupOpen);

  if (q.isError) {
    return (
      <Card className="border-[#e6e9f0] rounded-xl shadow-none">
        <CardContent className="py-4 text-sm text-rose-700">
          The follow-up list could not be read ({q.error?.message || "unknown error"}). Nothing has been lost; try again.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-[#e6e9f0] rounded-xl shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <ClipboardList className="h-4 w-4" /> Follow-up work
          <span className="text-xs font-normal text-slate-500">
            {counts.waiting} open{counts.protected ? `, ${counts.protected} needing a person` : ""}
          </span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Work an assessment or a run found but did not do. Unprotected items with acceptance criteria can be sent to the
          agent automatically; protected ones wait for you. Nothing here closes itself.
        </p>
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <p className="flex items-center gap-1.5 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />Reading the follow-ups…
          </p>
        ) : shown.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            {counts.closed > 0 && !showClosed ? "No open follow-ups." : "No follow-up work has been recorded yet."}
          </p>
        ) : (
          <ul>{shown.map((f) => <Row key={f.id} f={f} />)}</ul>
        )}
        {counts.closed > 0 && (
          <Button type="button" size="sm" variant="ghost" className="mt-1 h-7 text-xs" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? "Hide" : `Show ${counts.closed} closed`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
