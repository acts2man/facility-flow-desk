import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/lib/supabaseClient";
import { activeTicketRows, PIPELINE_STEPS, ticketCompletion, ticketProgress } from "@/lib/aiDeveloperTicketProgress";
import { supervisorStatus } from "@/lib/aiDeveloperSupervisorStatus";

const STALE_MINUTES = 15;
const formatAge = (stamp, now) => {
  if (!stamp) return "No event time";
  const minutes = Math.max(0, Math.floor((now - new Date(stamp).getTime()) / 60000));
  if (!Number.isFinite(minutes)) return "Unknown last update";
  return minutes < 1 ? "Updated just now" : minutes < 60 ? `Updated ${minutes}m ago` : `Updated ${Math.floor(minutes / 60)}h ago`;
};

export default function LiveTicketProgress({ onOpenHolds }) {
  const qc = useQueryClient();
  const [syncError, setSyncError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ["ai-dev-ticket-progress"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("ai_developer_ticket_progress_overview");
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 10000,
    refetchIntervalInBackground: false,
  });
  const supervision = useQuery({
    queryKey: ["ai-dev-supervision"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("ai_developer_supervisor_overview");
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });
  const supervisionById = new Map(
    (Array.isArray(supervision.data) ? supervision.data : []).map(s => [s.link_id,s])
  );
  const rows = activeTicketRows(data);
  const pendingIds = rows
    .filter(row => row.link?.kind === "assess" &&
      ["sent", "accepted", "investigating"].includes(row.link.status) &&
      !row.assessment?.classification)
    .map(row => row.link.issue_number).filter(Boolean).sort().join(",");
  // Restore assessment results when the webhook was lost or the body was cut.
  useEffect(() => {
    if (!pendingIds) return;
    let cancelled = false, working = false;
    const reconcile = async () => {
      if (cancelled || working || document.visibilityState === "hidden") return;
      working = true;
      try {
        const { error } = await supabase.functions.invoke("ai-dev-ticket-reconcile", {
          body: { action: "reconcile_automatic_tickets" },
        });
        if (error) throw error;
        if (!cancelled) {
          setSyncError("");
          await qc.invalidateQueries({ queryKey: ["ai-dev-ticket-progress"] });
        }
      } catch (e) {
        if (!cancelled) setSyncError(e?.message || "Could not synchronize ticket results");
      } finally { working = false; }
    };
    const initial = setTimeout(reconcile, 1000);
    const interval = setInterval(reconcile, 45000);
    return () => { cancelled = true; clearTimeout(initial); clearInterval(interval); };
  }, [pendingIds, qc]);
  return <Card className="rounded-2xl border-[#dfe5ef] shadow-none" data-testid="live-ticket-progress">
    <CardContent className="space-y-3 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-base">Live help-ticket progress</h2>
          <p className="text-xs text-muted-foreground">
            Active work shows an estimated percentage. Completed tickets show a full green bar.
          </p>
        </div>
        <span className="text-xs text-muted-foreground" role="status">
          {isLoading ? "Checking tickets…" : `Last checked ${new Date(dataUpdatedAt).toLocaleTimeString()}`}
        </span>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">Ticket progress unavailable: {error.message}</p>}
      {syncError && <p className="text-xs text-amber-800" role="alert">GitHub synchronization needs attention: {syncError}. The ticket list will continue refreshing.</p>}
      {!isLoading && !error && !rows.length && <p className="text-sm text-muted-foreground">No currently tracked help-ticket runs.</p>}
      {rows.map(row => {
        const progress = ticketProgress(row);
        const completion = ticketCompletion(row, progress, now);
        const stale = !progress.complete && progress.active && !progress.blocked && progress.status !== "assessed" &&
          progress.lastEvent && now - new Date(progress.lastEvent).getTime() > STALE_MINUTES * 60000;
        const steps = PIPELINE_STEPS.map((step,i) => ({ title: step, reached: i < progress.reached }));
        const completionLabel = progress.complete ? "Complete"
          : row.protected_review && progress.finishedAssessmentOnly ? "Review required"
          : progress.blocked ? "Needs attention"
          : progress.finishedAssessmentOnly ? "Waiting for implementation"
          : completion.moving ? "Estimated" : "Waiting for update";
        const supervisor = supervisorStatus(row, supervisionById.get(row.link?.id));
        return <div key={row.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold">{row.ticket_number || "Help ticket"} — {row.title}</p>
              <p className="text-xs text-muted-foreground">{progress.label}</p>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-xs text-muted-foreground">{formatAge(progress.lastEvent, now)}</div>
              <div className={`text-sm font-semibold tabular-nums ${progress.complete ? "text-emerald-700 dark:text-emerald-400" : "text-foreground"}`}>
                {completion.percent}% <span className="text-xs font-normal text-muted-foreground">
                  {completionLabel}
                </span>
              </div>
            </div>
          </div>
          {progress.complete ? (
            <div className="h-2 rounded-sm bg-emerald-600" role="progressbar"
              aria-label={`${row.ticket_number || "Help ticket"} completion`}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={100} />
          ) : (
            <div className="grid grid-cols-5 gap-1" role="progressbar"
              aria-label={`${row.ticket_number || "Help ticket"} verified engineering milestones`}
              aria-valuenow={progress.reached} aria-valuemin={0} aria-valuemax={progress.total}
              aria-valuetext={`${progress.reached} of ${progress.total} milestones recorded; not a percent complete`}>
              {steps.map((step,i) => <div key={step.title} className="space-y-1">
                <div className={`h-2 rounded-sm ${step.reached ? "bg-blue-600" : "bg-slate-200"}`} />
                <span className="block text-[10px] leading-tight text-slate-600">{step.title}</span>
              </div>)}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {progress.issueUrl && <a href={progress.issueUrl} target="_blank" rel="noopener noreferrer" className="underline">{progress.complete && row.link?.kind === "assess" ? "Assessment issue" : "GitHub issue"} #{row.link?.issue_number}</a>}
            {progress.prUrl && <a href={progress.prUrl} target="_blank" rel="noopener noreferrer" className="underline">Pull request</a>}
            {progress.testLabel && <span>{progress.testLabel}</span>}
            {progress.blocked && (onOpenHolds ? <button type="button" onClick={onOpenHolds} className="font-semibold text-amber-800 underline">Review in On Hold</button> : <span className="font-semibold text-amber-800">Needs attention</span>)}
            {stale && <span className="font-semibold text-amber-800">No new agent event for 15+ minutes</span>}
            {supervision.isError && <span className="font-semibold text-amber-800">Supervisor status unavailable</span>}
            {!progress.complete && supervisor.text && <span className={supervisor.kind === "checked" ? "text-slate-600" : "font-semibold text-amber-800"}>{supervisor.text}</span>}
          </div>
        </div>;
      })}
      <p className="text-xs text-muted-foreground">For open work, the five segments show recorded milestones through the draft PR.</p>
    </CardContent>
  </Card>;
}
