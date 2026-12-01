// Engineering thread panel: a persistent chat between the owner and the AI Developer, linked 1:1 to a support ticket.
// Admin-only. Rendered under the AI Triage panel in TicketDetail.
//
// This component does NOT itself invoke a model. It provides the UI that writes messages, questions and approvals
// to public.ai_developer_thread/message through the ai_developer_* functions. A Claude Code session the owner runs
// on their own account reads the thread (through the ai_dev_session_* functions, authorised by a separate scoped token
// the owner generates in /ai-developer) and posts assistant replies.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Bot, MessageSquare, ShieldAlert, Loader2, CircleDashed, CheckCircle2, GitPullRequest, Lock } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { clearAssessBlock, fetchAssessment, fetchTicketReassessment, fetchTicketProtectionReview, requestReassessment } from "@/lib/aiDeveloperAssessmentApi";
import { formatTimestamp } from "@/lib/dates";
import GithubHandoffPanel from "@/components/support/GithubHandoffPanel";

const STATUS_LABELS = {
  assessed: { label: "Assessed", icon: Bot, cls: "bg-indigo-100 text-indigo-900 border-indigo-300" },
  discussing: { label: "Discussing", icon: MessageSquare, cls: "bg-blue-50 text-blue-700 border-blue-200" },
  needs_clarification: { label: "Waiting on you", icon: CircleDashed, cls: "bg-amber-50 text-amber-800 border-amber-200" },
  plan_proposed: { label: "Plan proposed", icon: CircleDashed, cls: "bg-indigo-50 text-indigo-800 border-indigo-200" },
  plan_approved: { label: "Plan approved", icon: CheckCircle2, cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  in_progress: { label: "Implementing", icon: Loader2, cls: "bg-indigo-50 text-indigo-800 border-indigo-200" },
  pr_open: { label: "Draft PR open", icon: GitPullRequest, cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  closed: { label: "Closed", icon: CheckCircle2, cls: "bg-gray-100 text-gray-700 border-gray-200" },
};

async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default function EngineeringThreadPanel({ ticketId, threadId, supportTicketId, focusTarget, assessmentSummary, openQuestion, compactClarification = false, compactProtection = false, compactPlan = false, compactDetails = false, protectionLink, requestTitle }) {
  const key = ticketId ?? threadId;
  const reassessmentTicketId = ticketId ?? supportTicketId;
  const compact = compactClarification || compactProtection || compactPlan || compactDetails;
  const isAnswering = focusTarget === "questions" && !!assessmentSummary?.questions?.length;
  const detailsRef = useRef(null);
  const questionsRef = useRef(null);
  const planRef = useRef(null);
  const protectionRef = useRef(null);
  const replyRef = useRef(null);
  const qc = useQueryClient();
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const [answerSaved, setAnswerSaved] = useState(false);
  const [ack, setAck] = useState(false);
  const [reassessReason, setReassessReason] = useState("");
  const [reconsiderProtection, setReconsiderProtection] = useState(false);

  const threadQ = useQuery({
    queryKey: ["eng-thread", key], enabled: !!key,
    queryFn: async () => {
      const { data, error: e } = await supabase.from("ai_developer_thread")
        .select("id,title,request_text,engineering_status,module_id,protected_review,approved_plan_sha256,approved_plan_message_id,draft_pr_url,clarifying_questions,assess_blocked_at,assess_blocked_reason,source,created_at,updated_at")
        .eq(ticketId ? "ticket_id" : "id", key).maybeSingle();
      if (e && e.code !== "PGRST116") throw e;
      return data;
    },
  });
  const thread = threadQ.data;
  const requestQ = useQuery({
    queryKey: ["eng-ticket-request", reassessmentTicketId],
    enabled: compact && !!reassessmentTicketId,
    queryFn: async () => {
      const { data, error } = await supabase.from("support_ticket").select("description")
        .eq("id", reassessmentTicketId).maybeSingle();
      if (error) throw error;
      return data?.description;
    },
  });
  const ticketProtection = useQuery({
    queryKey: ["ticket-protection-review", reassessmentTicketId],
    enabled: compactProtection && !!reassessmentTicketId,
    queryFn: () => fetchTicketProtectionReview(reassessmentTicketId),
  });
  const canRequestReassessment = thread?.source === "ticket_auto" && thread.engineering_status === "assessed" && thread.protected_review;
  const assessmentQ = useQuery({
    queryKey: ["eng-thread-assessment", thread?.id], enabled: !reassessmentTicketId && (canRequestReassessment || (compactProtection && !!thread?.id)),
    queryFn: () => fetchAssessment(thread.id), refetchInterval: 15000,
  });
  const ticketReassessmentKey = ["ticket-reassessment", reassessmentTicketId];
  const ticketReassessmentQ = useQuery({
    queryKey: ticketReassessmentKey, enabled: !!reassessmentTicketId,
    queryFn: () => fetchTicketReassessment(reassessmentTicketId), refetchInterval: 15000,
  });
  const reassessment = reassessmentTicketId ? ticketReassessmentQ.data : (canRequestReassessment && assessmentQ.data
    ? { ...assessmentQ.data, thread_id: thread.id } : null);
  const messagesQ = useQuery({
    // compactPlan reads the proposed plan out of the message list, so it is the
    // one compact mode that still needs the messages.
    queryKey: ["eng-thread-messages", thread?.id], enabled: !!thread?.id && (!compact || compactPlan), refetchInterval: 15000,
    queryFn: async () => {
      const { data, error: e } = await supabase.from("ai_developer_message")
        .select("id,author_kind,kind,body,created_at").eq("thread_id", thread.id).order("id", { ascending: true }).limit(200);
      if (e) throw e;
      return data || [];
    },
  });

  const unblock = useMutation({
    mutationFn: () => clearAssessBlock(thread.id),
    onSuccess: () => { setError(""); qc.invalidateQueries({ queryKey: ["eng-thread", key] }); qc.invalidateQueries({ queryKey: ["eng-thread-messages", thread?.id] }); },
    onError: (e) => setError(e?.message || "Could not clear the block."),
  });

  const reassess = useMutation({
    mutationFn: requestReassessment,
    onSuccess: (_, request) => {
      qc.setQueryData(request.ticketId ? ["ticket-reassessment", request.ticketId] : ["eng-thread-assessment", request.threadId],
        (assessment) => assessment ? { ...assessment, reassessment_pending: true } : assessment);
      setReassessReason("");
      setReconsiderProtection(false);
      setError("");
      qc.invalidateQueries({ queryKey: ["eng-thread-messages", request.threadId] });
      qc.invalidateQueries({ queryKey: ["eng-thread", key] });
      qc.invalidateQueries({ queryKey: ["ai-dev-overview"] });
      qc.invalidateQueries({ queryKey: ["ai-dev-ticket-progress"] });
      qc.invalidateQueries({ queryKey: ["ticket-protection-review", request.ticketId] });
    },
    onError: (e) => setError(e?.message || "Could not request a new assessment."),
  });

  const openT = useMutation({
    mutationFn: async () => {
      const { data, error: e } = await supabase.rpc("ai_developer_open_ticket_thread", { p_ticket_id: ticketId });
      if (e) throw e;
      return data;
    },
    onSuccess: () => { setError(""); qc.invalidateQueries({ queryKey: ["eng-thread", key] }); },
    onError: (e) => setError(e?.message || "Could not open the engineering thread. Check the migration is deployed and you are a platform administrator."),
  });
  const post = useMutation({
    mutationFn: async (body) => {
      const { error: e } = await supabase.rpc("ai_developer_post_message", { p_thread_id: thread.id, p_body: body });
      if (e) throw e;
    },
    onSuccess: () => { setReply(""); setError(""); setAnswerSaved(true); qc.invalidateQueries({ queryKey: ["eng-thread-messages", thread.id] }); qc.invalidateQueries({ queryKey: ["ai-dev-overview"] }); qc.invalidateQueries({ queryKey: ["eng-thread", key] }); },
    onError: (e) => setError(e?.message || "Could not post the message."),
  });
  const approve = useMutation({
    mutationFn: async (m) => {
      const hash = await sha256Hex(m.body);
      const { error: e } = await supabase.rpc("ai_developer_thread_approve_plan", {
        p_thread_id: thread.id, p_message_id: m.id, p_plan_sha256: hash, p_protected_ack: !!ack,
      });
      if (e) throw e;
    },
    onSuccess: () => { setError(""); setAck(false); qc.invalidateQueries({ queryKey: ["eng-thread-messages", thread.id] }); qc.invalidateQueries({ queryKey: ["eng-thread", key] }); },
    onError: (e) => setError(e?.message || "Could not approve the plan."),
  });

  const latestPlan = useMemo(() => {
    const list = messagesQ.data || [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === "plan" && list[i].author_kind === "claude_code") return list[i];
    return null;
  }, [messagesQ.data]);

  useEffect(() => {
    if (compact || !focusTarget || thread && messagesQ.isPending) return;
    const target = { questions: questionsRef, plan: planRef, protection: protectionRef }[focusTarget];
    (target?.current || detailsRef.current)?.focus();
  }, [compact, focusTarget, thread?.id, messagesQ.isPending, reassessment?.revision]);

  const reassessmentQueued = reassessment?.reassessment_pending === true;
  const reassessmentForm = reassessment?.revision ? (
    <form className="space-y-2 rounded-md border border-slate-200 p-3 text-sm" onSubmit={(e) => {
      e.preventDefault();
      if (!reassessmentQueued && !reassess.isPending && reassessReason.trim().length >= 20) {
        reassess.mutate({ threadId: reassessment.thread_id, ticketId: reassessmentTicketId, revision: reassessment.revision,
          reason: reassessReason.trim(), reconsiderProtection });
      }
    }}>
      {reassessmentQueued ? <p role="status">Reassessment queued. The previous assessment remains in the audit history.</p> : <>
        <label className="block font-medium">
          {isAnswering ? "Answers for the AI Developer" : "Reason for a fresh assessment"}
          <Textarea value={reassessReason} onChange={(e) => setReassessReason(e.target.value)} maxLength={500} />
        </label>
        {!isAnswering && <label className="flex items-start gap-2 text-xs text-slate-700">
          <input type="checkbox" checked={reconsiderProtection} onChange={(e) => setReconsiderProtection(e.target.checked)} />
          Allow the new assessment to reconsider the previous assessment’s protection decision. Separate protected-code findings stay in force.
        </label>}
        <Button type="submit" size="sm" variant="outline" disabled={reassess.isPending || reassessReason.trim().length < 20}>
          {reassess.isPending ? "Queueing…" : isAnswering ? "Submit answers and reassess" : "Request reassessment"}
        </Button>
      </>}
    </form>
  ) : null;
  const clarifying = [...new Set([
    ...(thread?.engineering_status === "needs_clarification" && Array.isArray(thread.clarifying_questions) ? thread.clarifying_questions : []),
    ...(Array.isArray(assessmentSummary?.questions) ? assessmentSummary.questions : []),
    openQuestion,
  ].filter(Boolean))];
  const request = requestQ.data || thread?.request_text || assessmentSummary?.intent || requestTitle;
  // Same concise shape as the clarification view: what was asked, what the AI
  // Developer wants, and the decision - directly under the ticket instead of a
  // full thread at the bottom of the page.
  if (compactPlan) {
    const planText = latestPlan?.body?.trim();
    const canApprove = !!latestPlan && thread?.engineering_status === "plan_proposed"
      && thread?.approved_plan_message_id !== latestPlan.id;
    return (
      <section aria-label="Proposed plan" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm">
        <div>
          <p className="font-semibold">What the requester asked for</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{request || "Request unavailable."}</p>
        </div>
        <div>
          <p className="font-semibold">What the AI Developer proposes</p>
          {messagesQ.isPending ? <p className="mt-1" role="status">Loading the plan…</p>
            : messagesQ.isError ? <p className="mt-1" role="alert">The plan could not be loaded. Try reopening this section.</p>
            : planText ? <p className="mt-1 whitespace-pre-wrap break-words">{planText}</p>
            : <p className="mt-1" role="status">No plan text is recorded yet. Check GitHub for the latest updates.</p>}
        </div>
        {thread?.approved_plan_message_id && latestPlan && thread.approved_plan_message_id === latestPlan.id
          ? <p role="status" className="font-medium text-emerald-700">This plan is approved.</p>
          : canApprove && <div className="space-y-2">
              {thread.protected_review && (
                <label className="flex items-start gap-2 text-xs text-rose-900">
                  <input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)} className="mt-0.5" />
                  <span>I understand this plan touches protected billing / payroll / access code. I have read it in full and I take responsibility for the merged pull request.</span>
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => approve.mutate(latestPlan)}
                  disabled={approve.isPending || (thread.protected_review && !ack)}>
                  {approve.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Approving…</> : "Approve this plan"}
                </Button>
              </div>
            </div>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </section>
    );
  }

  // Failed checks, a deployment problem or another blocker. The row above
  // already states the reason, so this adds the request and the evidence.
  if (compactDetails) {
    const link = protectionLink || {};
    const facts = [
      link.tests_state === "passed" ? "Tests passed" : link.tests_state === "failed" ? "Tests FAILED" : null,
      link.policy_state === "protected" ? "Protected files changed" : null,
      link.release_state ? `Release: ${String(link.release_state).replace(/_/g, " ")}` : null,
      link.status ? `Assignment: ${String(link.status).replace(/_/g, " ")}` : null,
    ].filter(Boolean);
    return (
      <section aria-label="What needs attention" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm">
        <div>
          <p className="font-semibold">What the requester asked for</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{request || "Request unavailable."}</p>
        </div>
        {!!facts.length && <div>
          <p className="font-semibold">What is recorded</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">{facts.map(fact => <li key={fact}>{fact}</li>)}</ul>
        </div>}
        {(link.issue_url || link.pr_url) && <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {link.issue_url && <a href={link.issue_url} target="_blank" rel="noopener noreferrer" className="underline">GitHub issue{link.issue_number ? ` #${link.issue_number}` : ""}</a>}
          {link.pr_url && <a href={link.pr_url} target="_blank" rel="noopener noreferrer" className="underline">Pull request{link.pr_number ? ` #${link.pr_number}` : ""}</a>}
        </div>}
      </section>
    );
  }

  if (compactProtection) {
    const assessment = ticketProtection.data ?? assessmentQ.data ?? assessmentSummary;
    const list = value => Array.isArray(value) ? value.filter(item => typeof item === "string" && item.trim()) : [];
    const needed = clarifying.length ? clarifying : list(assessment?.requirements);
    const impact = list(assessment?.cross_module_risks);
    const expected = list(assessment?.acceptance_criteria);
    const summary = assessment?.summary?.trim();
    const reason = assessment?.protection_finding ?? (protectionLink?.policy_state === "protected"
      ? "The code check found protected files in the proposed change."
      : assessment?.protected_area
        ? "The assessment found that the proposed change reaches a protected workflow."
        : "A protected-code finding was recorded for this ticket.");
    return (
      <section aria-label="Protected review" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm">
        <div>
          <p className="font-semibold">What the requester asked for</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{request || "Request unavailable."}</p>
        </div>
        {ticketProtection.fetchStatus === "fetching" && !ticketProtection.data ? <p role="status">Loading the recorded review…</p>
          : ticketProtection.isError ? <p role="alert">The recorded review could not be loaded. <Button size="sm" variant="link" onClick={() => ticketProtection.refetch()}>Try again</Button></p> : <>
        <div>
          <p className="font-semibold">What the AI Developer needs</p>
          {needed.length ? <ul className="mt-1 list-disc space-y-1 pl-5">{needed.map((item, index) => <li key={index}>{item}</li>)}</ul>
            : <p className="mt-1">No specific information or decision was recorded.</p>}
        </div>
        <div>
          <p className="font-semibold">Why this needs protected review</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{summary || reason}</p>
        </div>
        <div>
          <p className="font-semibold">What the change would affect</p>
          {impact.length || expected.length ? <ul className="mt-1 list-disc space-y-1 pl-5">
            {(impact.length ? impact : expected).map((item, index) => <li key={index}>{item}</li>)}
          </ul> : <p className="mt-1">No specific impact was recorded.</p>}
        </div>
        </>}
        {reassessmentForm}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </section>
    );
  }
  if (compactClarification) {
    const waiting = reassessmentTicketId ? ticketReassessmentQ.isPending : threadQ.isPending;
    const readError = reassessmentTicketId ? ticketReassessmentQ.isError : threadQ.isError;
    const answer = reply.trim();
    return (
      <section aria-label="Information needed" className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-sm">
        <div>
          <p className="font-semibold">What the requester asked for</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{request || "Request unavailable."}</p>
        </div>
        <div>
          <p className="font-semibold">What the AI Developer needs</p>
          {clarifying.length ? <ul className="mt-1 list-disc space-y-1 pl-5">{clarifying.map(question => <li key={question}>{question}</li>)}</ul>
            : <p className="mt-1">Describe the screen, what you did, and what should happen.</p>}
        </div>
        {reassessmentQueued ? <p role="status">A fresh assessment is queued.</p>
          : answerSaved ? <>
              <p role="status">Answer saved.</p>
              {thread && <GithubHandoffPanel thread={thread} compactFollowup />}
            </>
          : waiting ? <p role="status">Loading the reply form…</p>
          : readError || !reassessment?.revision && !thread ? <p role="alert">The reply form could not be loaded. Try reopening this section.</p>
          : <form className="space-y-2" onSubmit={event => {
              event.preventDefault();
              if (!answer || reassess.isPending || post.isPending) return;
              if (reassessment?.revision) {
                reassess.mutate({ threadId: reassessment.thread_id, ticketId: reassessmentTicketId,
                  revision: reassessment.revision, reason: `Answer to the ticket clarification: ${answer}`, reconsiderProtection: false });
              } else {
                post.mutate(answer);
              }
            }}>
              <label className="block font-medium">
                Your answer
                <Textarea className="mt-1" rows={3} value={reply} onChange={event => setReply(event.target.value)}
                  maxLength={reassessment?.revision ? 460 : 2000} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={!answer || reassess.isPending || post.isPending}>
                  {reassess.isPending || post.isPending ? "Submitting…" : "Submit answer"}
                </Button>
                {reassessment?.revision && <Button type="button" size="sm" variant="outline" disabled={reassess.isPending || post.isPending}
                  onClick={() => reassess.mutate({ threadId: reassessment.thread_id, ticketId: reassessmentTicketId,
                    revision: reassessment.revision, reconsiderProtection: false,
                    reason: "Research the open questions using the ticket, linked context and relevant code. Report what is known and ask only for the smallest missing fact that the available evidence cannot establish." })}>
                  Ask AI Developer to research again
                </Button>}
              </div>
            </form>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </section>
    );
  }
  if (!thread && ticketId && (ticketReassessmentQ.isPending || threadQ.isPending)) return null;
  if (!thread && reassessmentForm) {
    return (
      <Card className="mb-4 border-slate-200">
        <CardContent className="space-y-3 py-4">
          <p className="text-sm font-semibold">Engineering reassessment</p>
          <div ref={protectionRef} tabIndex={-1}>{reassessmentForm}</div>
          {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        </CardContent>
      </Card>
    );
  }
  if (!thread && threadId) return <p role="status" className="text-sm text-muted-foreground">
    {threadQ.isPending ? "Opening engineering details…" : "The engineering thread could not be loaded. Refresh the queue or check the linked GitHub issue."}
  </p>;
  if (!thread) {
    return (
      <Card className="mb-4 border-slate-200 bg-slate-50">
        <CardContent className="py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-sm text-slate-700">
            <Bot className="w-4 h-4 text-slate-500" />
            <span>Open an engineering thread to discuss this ticket with the AI Developer. The thread is persistent and uses authorized, redacted context.</span>
          </div>
          <Button size="sm" onClick={() => openT.mutate()} disabled={openT.isPending}>
            {openT.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Opening…</> : <>Open engineering thread</>}
          </Button>
          {error && <p className="w-full text-xs text-rose-700">{error}</p>}
        </CardContent>
      </Card>
    );
  }

  const status = STATUS_LABELS[thread.engineering_status] || { label: thread.engineering_status, icon: CircleDashed, cls: "bg-gray-100 text-gray-700 border-gray-200" };
  const StatusIcon = status.icon;

  return (
    <Card className="mb-4 border-slate-200">
      <CardContent className="py-4 space-y-3" ref={detailsRef} tabIndex={-1}>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Bot className="w-4 h-4 text-indigo-600" />Engineering thread</span>
          <Badge variant="outline" className={`text-xs ${status.cls}`}>
            <StatusIcon className={`w-3 h-3 mr-1 ${thread.engineering_status === "in_progress" ? "animate-spin" : ""}`} />
            {status.label}
          </Badge>
          {thread.protected_review && (
            <Badge variant="outline" className="text-xs bg-rose-100 text-rose-900 border-rose-300">
              <ShieldAlert className="w-3 h-3 mr-1" />Protected review
            </Badge>
          )}
          {thread.draft_pr_url && (
            <a href={thread.draft_pr_url} target="_blank" rel="noopener noreferrer" className="text-xs text-indigo-700 hover:underline inline-flex items-center gap-1">
              <GitPullRequest className="w-3 h-3" />Draft PR
            </a>
          )}
        </div>
        {thread.assess_blocked_at && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
            <p>
              <span className="font-semibold">The automatic assessment was not sent.</span>{" "}
              {thread.assess_blocked_reason || "The ticket's own text did not pass the content scan."}{" "}
              Nothing left the CRM. Edit the ticket text if it holds personal detail, then clear this.
            </p>
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={unblock.isPending} onClick={() => unblock.mutate()}>
              {unblock.isPending ? <><Loader2 className="w-3 h-3 mr-1 animate-spin" />Clearing…</> : "Clear the block"}
            </Button>
          </div>
        )}
        {thread.source === "ticket_auto" && !thread.assess_blocked_at && (
          <p className="text-xs text-slate-600">Opened automatically from the ticket: no one had to translate it into an assignment.</p>
        )}
        {(!isAnswering && reassessmentForm || focusTarget === "protection") && <div ref={protectionRef} tabIndex={-1} className="space-y-2">
          {assessmentSummary?.intent && <p className="text-sm">{assessmentSummary.intent}</p>}
          {reassessmentForm || <p className="text-sm">Review the findings and plan in this thread. Use the GitHub handoff to send a narrower follow-up when available.</p>}
        </div>}
        {(clarifying.length > 0 || focusTarget === "questions") && (
          <div ref={questionsRef} tabIndex={-1} className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-semibold mb-1">Information needed</p>
            {clarifying.length ? <ul className="list-disc pl-5 space-y-0.5">{clarifying.map(q => <li key={q}>{q}</li>)}</ul>
              : <p>There is no specific question recorded. Check the latest findings and add the screen, desired behavior, or scope that would help clarify the request.</p>}
            {isAnswering && reassessmentForm ? <div className="mt-2">{reassessmentForm}</div>
              : <p className="mt-2">Save an engineering reply. Use Send my answers in the GitHub handoff when it’s available.</p>}
          </div>
        )}
        {focusTarget === "details" && assessmentSummary?.intent && <p className="text-sm">{assessmentSummary.intent}</p>}
        {focusTarget === "plan" && !latestPlan && <p className="text-sm" role="status">No plan text is recorded yet. Check GitHub for the latest updates.</p>}
        <GithubHandoffPanel thread={thread} />
        <div className="max-h-96 overflow-y-auto space-y-2 pr-1">
          {(messagesQ.data || []).map((m) => {
            const mine = m.author_kind === "owner";
            const sys = m.author_kind === "system";
            const isPlan = m.kind === "plan";
            const approvedHere = thread.approved_plan_message_id === m.id;
            return (
              <div key={m.id} ref={m === latestPlan ? planRef : undefined} tabIndex={m === latestPlan ? -1 : undefined} className={sys ? "text-xs text-slate-500 italic" : `rounded-md p-2.5 text-sm ${mine ? "bg-indigo-50 border border-indigo-200 ml-6" : "bg-slate-50 border border-slate-200 mr-6"}`}>
                {!sys && (
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 mb-1">
                    <span className="font-medium">{mine ? "You" : m.author_kind === "claude_code" ? "AI Developer" : m.author_kind}</span>
                    {isPlan && <Badge variant="outline" className="h-4 px-1 text-[10px] bg-indigo-50 text-indigo-800 border-indigo-200">Plan</Badge>}
                    {m.kind === "question" && <Badge variant="outline" className="h-4 px-1 text-[10px] bg-amber-50 text-amber-800 border-amber-200">Question</Badge>}
                    {approvedHere && <Badge variant="outline" className="h-4 px-1 text-[10px] bg-emerald-50 text-emerald-800 border-emerald-200"><Lock className="w-2.5 h-2.5 mr-0.5" />Approved</Badge>}
                    <span className="ml-auto">{formatTimestamp(m.created_at)}</span>
                  </div>
                )}
                <div className="whitespace-pre-wrap break-words">{m.body}</div>
                {m === latestPlan && focusTarget === "plan" && !approvedHere && (
                  <Button className="mt-2" size="sm" variant="outline" onClick={() => {
                    setReply(current => current || "Please find a narrower way to meet the ticket requirements within the permitted files. Explain any behavior that would require protected code.");
                    replyRef.current?.focus();
                  }}>Draft a request for a narrower plan</Button>
                )}
                {isPlan && !approvedHere && m === latestPlan && thread.engineering_status === "plan_proposed" && (
                  <div className="mt-2 pt-2 border-t border-slate-200 space-y-2">
                    {thread.protected_review && (
                      <label className="flex items-start gap-2 text-xs text-rose-900">
                        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5" />
                        <span>I understand this plan touches protected billing / payroll / access code. I have read it in full and I take responsibility for the merged pull request.</span>
                      </label>
                    )}
                    <Button size="sm" onClick={() => approve.mutate(m)} disabled={approve.isPending || (thread.protected_review && !ack)}>
                      {approve.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Approving…</> : <>Approve this plan</>}
                    </Button>
                    <p className="text-[11px] text-slate-500">Approving binds this exact plan (SHA-256). A revised plan always needs a fresh approval. Nothing is merged or deployed by this system.</p>
                  </div>
                )}
              </div>
            );
          })}
          {(messagesQ.data || []).length === 0 && <p className="text-xs text-slate-500">No messages yet.</p>}
        </div>
        {thread.engineering_status !== "closed" && (
          <div className="space-y-2">
            <Textarea
              ref={replyRef}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              aria-label="Internal engineering reply"
              placeholder="Answer the questions above or describe which screen and behavior you want changed."
              rows={3}
              className="resize-none text-sm"
            />
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500">The AI Developer reads this thread through a scoped, revocable token you generate in /ai-developer. Health details are masked before it ever sees them.</p>
              <Button size="sm" onClick={() => post.mutate(reply.trim())} disabled={!reply.trim() || post.isPending}>
                {post.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Posting…</> : "Save engineering reply"}
              </Button>
            </div>
          </div>
        )}
        {error && <p className="text-xs text-rose-700">{error}</p>}
      </CardContent>
    </Card>
  );
}
