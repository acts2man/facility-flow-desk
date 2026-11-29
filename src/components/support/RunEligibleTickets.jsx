import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Bot, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { ticketBatchCounts, ticketBatchItems, ticketBatchNeedsAttention } from "@/lib/aiDeveloperTicketBatch";

/**
 * One action to discover and send eligible help tickets to the established
 * Claude Code engineering pipeline. NOT an agent execution credential.
 * The server authenticates a live admin and checks all existing dispatch gates.
 */
export default function RunEligibleTickets() {
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");

  const run = async () => {
    if (running) return;
    setRunning(true); setResult(null); setError(""); setRefreshError("");
    try {
      const { data: refresh, error: reassessmentError } = await supabase.rpc("ai_developer_refresh_ticket_assessments", { p_limit: 3 });
      if (reassessmentError) setRefreshError(reassessmentError.message || "Could not refresh older assessments.");
      const { data, error: invokeError } = await supabase.functions.invoke("ai-dev-run-tickets", {
        body: { action: "run_eligible_tickets", assess_limit: 3, implement_limit: 2 },
      });
      if (invokeError) throw invokeError;
      if (!data || !data.assess || !data.implement) throw new Error("Dispatcher returned no usable report.");
      setResult({ ...data, refresh });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["ai-dev-overview"] }),
        qc.invalidateQueries({ queryKey: ["ai-dev-threads"] }),
        qc.invalidateQueries({ queryKey: ["gh-handoff-links"] }),
      ]);
    } catch (e) {
      setError(e?.message || "Could not start the ticket run.");
    } finally { setRunning(false); }
  };

  const assess = result?.assess;
  const implement = result?.implement;
  const dispatched = ticketBatchCounts(result).total;
  const details = ticketBatchItems(result);
  const needsAttention = ticketBatchNeedsAttention(result);

  return <Card className="border-[#dfe5ef] rounded-2xl shadow-none">
    <CardContent className="py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5 text-[#bd8420]" />
          <div>
            <h2 className="font-semibold">Run AI Developer on help tickets</h2>
            <p className="text-xs text-muted-foreground max-w-2xl">
              Find available help tickets, refresh older protected assessments eligible for reconsideration, and send eligible work to Claude Code.
              Protected and incomplete requests are held for review. Results and PRs appear in the queue and activity log below.
            </p>
          </div>
        </div>
        <Button onClick={run} disabled={running}>
          {running ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Finding tickets…</> : "Find and process help tickets"}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error} Check AI Developer GitHub settings and function deployment.</p>}
      {refreshError && <p role="alert" className="text-sm text-destructive">Older assessments: {refreshError}</p>}
      {result && <div className="rounded-md border bg-slate-50 p-3 space-y-2" role="status">
        <p className="text-sm font-medium">
          {dispatched > 0 ? `${dispatched} GitHub assignment(s) dispatched` : "No assignments dispatched"}
        </p>
        <p className="text-xs text-slate-600">
          Assessment: {assess?.dispatched ?? 0} dispatched of {assess?.considered ?? 0} considered.
          Implementation: {implement?.dispatched ?? 0} dispatched of {implement?.considered ?? 0} considered.
        </p>
        {result.refresh?.queued > 0 && <p className="text-xs text-slate-600">
          {result.refresh.queued} older assessment(s) queued for a fresh decision. The scheduler will pick up any that remain queued.
        </p>}
        {result.refresh?.already_running && <p className="text-xs text-slate-600">Another refresh is already running.</p>}
        {result.refresh?.skipped > 0 && <p className="text-xs text-slate-600">{result.refresh.skipped} ticket(s) changed during the refresh and were skipped.</p>}
        {assess?.reason && <p className="text-xs text-slate-600">Assessment: {assess.reason}</p>}
        {implement?.reason && <p className="text-xs text-slate-600">Implementation: {implement.reason}</p>}
        {needsAttention.length > 0 && <p className="text-xs text-amber-800">{needsAttention.length} ticket(s) need review or a retry; see results below.</p>}
        {details.length > 0 && <div className="space-y-1">
          {details.map((item, i) => <p key={i} className="text-xs break-words">
            <span className="font-medium">{item.stage} · {item.ticket || item.thread || "Ticket"}:</span> {item.outcome || "Unknown"}
            {item.issue_number ? <> · <a href={`https://github.com/acts2man/facility-flow-desk/issues/${item.issue_number}`} target="_blank" rel="noopener noreferrer" className="underline">GitHub issue #{item.issue_number}</a></> : null}
            {item.reason ? ` · ${item.reason}` : ""}
          </p>)}
        </div>}
        <p className="text-xs text-muted-foreground">
          Dispatched means sent to GitHub, not fixed. Claude Code performs work separately; check the engineering queue for findings, tests, PR links and unresolved follow-ups.
        </p>
      </div>}
    </CardContent>
  </Card>;
}
