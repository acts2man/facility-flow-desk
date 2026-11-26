import GithubHandoffSettings from "@/components/support/GithubHandoffSettings";
import EngineeringQueue from "@/components/support/EngineeringQueue";
import RunEligibleTickets from "@/components/support/RunEligibleTickets";
import LiveTicketProgress from "@/components/support/LiveTicketProgress";
import ClaudeChatTrackerImport from "@/components/support/ClaudeChatTrackerImport";
import { draftAssignmentFromChatTracker } from "@/lib/claudeChatTrackerIntake";
import ActivityLog from "@/components/support/ActivityLog";
import FollowupList from "@/components/support/FollowupList";
import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Link } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowRight, Bot, CheckCircle2, CircleDashed, ClipboardCopy, GitPullRequest, LockKeyhole, ShieldCheck, Terminal,
  FileCode2, ServerCog, AlertTriangle, XCircle, RotateCcw, Ban, KeyRound, DollarSign, Loader2,
} from "lucide-react";
import {
  AREAS, STEPS, statusInfo, isActive, canCancel, canRetry, canApprovePlan, canApprovePublish, isTrustedPrUrl, formatUsd, shortSha,
  workerStatus, planReview, verificationReview, generateWorkerToken, sha256Hex,
} from "@/lib/aiDeveloper";

const INITIAL_TASK = { title: "", description: "", kind: "feature", area: "dashboard_ui", acceptance: "" };
const JOB_COLUMNS = "id,kind,area,title,description,acceptance,status,cost_usd,draft_pr_url,pr_branch,error_summary,plan_summary,investigation,scoped_task,scoped_task_sha256,investigation_source_sha,verified_tree_sha,verification,created_at,updated_at";
const TONE = {
  neutral: "border-border bg-muted/40 text-muted-foreground",
  active: "border-[#bfd5f5] bg-[#eef5ff] text-[#2f62a8]",
  attention: "border-[#f1d9a6] bg-[#fff7e6] text-[#8a5a00]",
  success: "border-[#bfe3cc] bg-[#effaf3] text-[#1f7a43]",
  warning: "border-[#f1d9a6] bg-[#fff7e6] text-[#8a5a00]",
  error: "border-destructive/30 bg-destructive/5 text-destructive",
};

function makeBrief(task) {
  return [
    "# AI Developer assignment", "",
    `Type: ${task.kind === "bugfix" ? "Bug fix" : "Feature"}`,
    `Area: ${AREAS.find((a) => a.value === task.area)?.label || "Dashboard"}`,
    `Title: ${task.title.trim()}`, "", "## Request", task.description.trim(), "",
    "## How I will know it works", task.acceptance.trim() || "Investigate first, propose acceptance criteria and wait for approval.",
  ].join("\n");
}

function Metric({ label, value, note, icon: Icon }) {
  return (
    <Card className="border-[#dfe5ef] shadow-none rounded-2xl bg-white dark:bg-card">
      <CardContent className="p-5 flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#64748b] dark:text-muted-foreground">{label}</p>
          <p className="mt-2 text-[27px] font-bold tracking-tight text-[#111c35] dark:text-foreground">{value}</p>
          <p className="mt-1 text-xs text-muted-foreground">{note}</p>
        </div>
        <span className="rounded-lg bg-[#e9f1ff] p-2.5"><Icon className="h-4 w-4 text-[#3977c7]" /></span>
      </CardContent>
    </Card>
  );
}

function StatusPill({ status }) {
  const s = statusInfo(status);
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE[s.tone]}`}>
    {isActive(status) && <Loader2 className="h-3 w-3 animate-spin" />}{s.label}
  </span>;
}

function Progress({ status }) {
  const s = statusInfo(status);
  return (
    <ol className="flex flex-wrap gap-1.5" aria-label="Progress">
      {STEPS.map((step, i) => {
        const done = s.step !== null && i < s.step, current = s.step === i;
        return <li key={step.key} className={`rounded-md border px-2 py-1 text-[11px] ${done ? TONE.success : current ? TONE[s.tone] : "border-border text-muted-foreground"}`}>
          {done ? "✓ " : ""}{step.label}
        </li>;
      })}
    </ol>
  );
}

function Section({ title, children }) {
  return <div className="space-y-1"><p className="text-xs font-semibold uppercase tracking-wide text-[#52698a]">{title}</p>{children}</div>;
}

const callRpc = async (name, args) => { const { error } = await supabase.rpc(name, args); if (error) throw error; };

/**
 * Owner-only console for the AI Developer. The browser never holds a model key, GitHub credential or the worker token after it is shown
 * once. Every state change is a database function that checks the caller (active platform admin, the job's requester) and binds the
 * approval to what was shown: the task hash for a plan, the verified git tree for publishing. The worker runs in a separate Codespace.
 */
export default function AIDeveloper() {
  const { actualUser, isImpersonating } = useAuth();
  const owner = !isImpersonating && actualUser?.role === "admin";
  const [showLegacy, setShowLegacy] = useState(false);
  const [tab, setTab] = useState("tickets");
  const [task, setTask] = useState(INITIAL_TASK);
  const qc = useQueryClient();
  const [selected, setSelected] = useState(null);
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const [newToken, setNewToken] = useState("");

  const canPrepare = task.title.trim().length >= 5 && task.description.trim().length >= 15;
  const { data: jobs = [], error: queueError } = useQuery({
    queryKey: ["ai-dev-jobs", actualUser?.id], enabled: owner, refetchInterval: 10000,
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_developer_job").select(JOB_COLUMNS).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data || [];
    },
  });
  const { data: worker = null, error: workerError } = useQuery({
    queryKey: ["ai-dev-worker"], enabled: owner, refetchInterval: 15000,
    queryFn: async () => {
      const [state, conn] = await Promise.all([
        supabase.from("ai_developer_worker_state").select("state,head_sha,message,last_seen_at,current_job_id").maybeSingle(),
        supabase.rpc("ai_developer_worker_connection"),
      ]);
      if (state.error) throw state.error;
      if (conn.error) throw conn.error;
      return { state: state.data, connection: Array.isArray(conn.data) ? conn.data[0] : conn.data };
    },
  });
  const current = jobs.find((job) => job.id === selected) || jobs[0] || null;
  const { data: events = [] } = useQuery({
    queryKey: ["ai-dev-events", current?.id], enabled: owner && Boolean(current?.id), refetchInterval: 10000,
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_developer_event").select("id,stage,status,message,cost_usd,created_at")
        .eq("job_id", current.id).order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      return data || [];
    },
  });

  const refresh = () => { setError(""); qc.invalidateQueries({ queryKey: ["ai-dev-jobs"] }); qc.invalidateQueries({ queryKey: ["ai-dev-events"] }); qc.invalidateQueries({ queryKey: ["ai-dev-worker"] }); };
  const fail = (fallback) => (err) => setError(err?.message || fallback);
  const action = useMutation({ mutationFn: ({ name, args }) => callRpc(name, args), onSuccess: refresh, onError: fail("The action was refused. Reload and try again.") });
  const enqueue = useMutation({
    mutationFn: async (input) => {
      const { data, error } = await supabase.from("ai_developer_job")
        .insert({ kind: input.kind, area: input.area, title: input.title.trim(), description: input.description.trim(), acceptance: input.acceptance.trim() })
        .select("id").single();
      if (error) throw error;
      return data;
    },
    onSuccess: (job) => { setSelected(job.id); setTask(INITIAL_TASK); refresh(); },
    onError: fail("Could not save the assignment. Check that the queue migration is deployed and your account is an administrator."),
  });
  const connect = useMutation({
    mutationFn: async () => {
      const token = generateWorkerToken();
      await callRpc("ai_developer_register_worker", { p_token_sha256: await sha256Hex(token), p_label: "Codespace worker" });
      return token;
    },
    onSuccess: (token) => { setNewToken(token); refresh(); },
    onError: fail("Could not connect a worker. Check that the worker migration is deployed."),
  });

  // ── Claude Code session (separate from the Codespace worker) ─────────────
  // The Codespace worker above runs on API-key billing. The session below is the owner's own `claude` CLI on their own
  // machine, reading Help & Support ticket threads through the scoped token generated here. It is the subscription-safe
  // route: the CRM never sees an Anthropic credential. See docs/agent/UNIFIED_AI_SUPPORT.md.
  const [newSessionToken, setNewSessionToken] = useState("");
  const { data: session = null, error: sessionError } = useQuery({
    queryKey: ["ai-dev-session"], enabled: owner, refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("ai_developer_session_connection");
      if (error) throw error;
      return Array.isArray(data) ? data[0] : data;
    },
  });
  const { data: threads = [] } = useQuery({
    queryKey: ["ai-dev-threads"], enabled: owner, refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_developer_thread")
        .select("id,title,engineering_status,module_id,protected_review,draft_pr_url,updated_at,ticket_id")
        .order("updated_at", { ascending: false }).limit(20);
      if (error) throw error;
      return data || [];
    },
  });
  const connectSession = useMutation({
    mutationFn: async () => {
      const token = generateWorkerToken();
      await callRpc("ai_developer_register_session", { p_token_sha256: await sha256Hex(token), p_label: "Claude Code session" });
      return token;
    },
    onSuccess: (token) => { setNewSessionToken(token); refresh(); qc.invalidateQueries({ queryKey: ["ai-dev-session"] }); },
    onError: fail("Could not connect a session. Check that the ticket-thread migration is deployed."),
  });
  const revokeSession = useMutation({
    mutationFn: () => callRpc("ai_developer_revoke_session", {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ai-dev-session"] }); },
    onError: fail("Could not disconnect the session."),
  });

  if (!owner) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-3">
        <LockKeyhole className="h-9 w-9 mx-auto text-muted-foreground" />
        <h1 className="text-xl font-semibold">Restricted workspace</h1>
        <p className="text-sm text-muted-foreground">Only a signed-in platform administrator can view this development console. It is unavailable during impersonation.</p>
      </div>
    );
  }

  const ws = workerStatus(worker?.state);
  const connected = worker?.connection?.connected === true;
  const totalSpend = jobs.reduce((n, j) => n + (Number(j.cost_usd) || 0), 0);
  const copy = async (text, what) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); setError(""); }
    catch { setError("Clipboard access was blocked. Select the text and copy it manually."); }
  };
  const confirmRun = (message, name, args) => { if (window.confirm(message)) action.mutate({ name, args }); };
  const prepareDraft = (event) => {
    event.preventDefault();
    setError("");
    if (!canPrepare) { setError("Add a title and describe what should change before submitting."); return; }
    enqueue.mutate(task);
  };
  const prepareFromTracker = (item) => {
    // Human-only review: does not queue work or authorize implementation.
    setTask(draftAssignmentFromChatTracker(item));
    setTab("settings");
    setShowLegacy(true);
  };
  const plan = current ? planReview(current) : null;
  const verified = current ? verificationReview(current) : null;

  return (
    <div className="w-full max-w-[1440px] mx-auto py-1 space-y-6 text-[#12213a] dark:text-foreground">
      <div className="flex flex-wrap gap-4 justify-between items-start pt-5">
        <div>
          <h1 className="text-[23px] font-bold tracking-tight">AI Developer</h1>
          <p className="mt-1 text-sm text-[#7183a3] dark:text-muted-foreground max-w-2xl">
            Track help tickets, review work on hold, and follow engineering changes through release.
          </p>
        </div>
        <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium ${TONE[ws.tone]}`}>
          {ws.online ? <CheckCircle2 className="h-3.5 w-3.5" /> : <CircleDashed className="h-3.5 w-3.5" />} Worker: {ws.label}
        </span>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList aria-label="AI Developer workspace" className="h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="tickets">Help Tickets</TabsTrigger>
          <TabsTrigger value="holds">On Hold</TabsTrigger>
          <TabsTrigger value="queue">Engineering Queue</TabsTrigger>
          <TabsTrigger value="activity">Engineering Activity</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="tickets" className="space-y-4">
          <RunEligibleTickets />
          <LiveTicketProgress onOpenHolds={() => setTab("holds")} />
        </TabsContent>

        <TabsContent value="holds" className="space-y-4">
          <EngineeringQueue onHold />
          <FollowupList />
        </TabsContent>

        <TabsContent value="queue"><EngineeringQueue /></TabsContent>
        <TabsContent value="activity"><ActivityLog /></TabsContent>

        <TabsContent value="settings" className="space-y-4">
          <GithubHandoffSettings />
          <ClaudeChatTrackerImport onPrepareAssignment={prepareFromTracker} />

      <details open={showLegacy} onToggle={event => setShowLegacy(event.currentTarget.open)} className="rounded-xl border border-[#e6e9f0] bg-white dark:bg-card">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Legacy Codespaces worker and copy/paste session</summary>
        <div className="space-y-6 p-4 pt-2">
      <Card className="border-[#e6e9f0] rounded-xl shadow-none">
        <CardContent className="py-4 flex flex-wrap items-start gap-4 justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <ServerCog className="w-5 h-5 shrink-0 text-[#3977c7] mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold text-sm">Isolated worker: {ws.label}</p>
              <p className="text-sm text-muted-foreground mt-1">{workerError ? "Worker status is unavailable. Apply the reviewed worker migration first." : ws.detail}</p>
              {worker?.state?.head_sha && <p className="text-xs text-muted-foreground mt-1">Running reviewed main commit <code>{shortSha(worker.state.head_sha)}</code>. Last report {new Date(worker.state.last_seen_at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT.</p>}
              <p className="text-xs text-muted-foreground mt-1">The worker runs in a GitHub Codespace on <code>main</code> that you start. The model key and GitHub login stay there; this page never receives them. Setup: <code>docs/agent/CRM_WORKER.md</code>.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={connect.isPending || Boolean(workerError)}
              onClick={() => { if (window.confirm(connected ? "Create a new worker token? The current token stops working immediately." : "Create a worker token? It is shown once; store it as a Codespaces secret.")) connect.mutate(); }}>
              <KeyRound className="h-4 w-4 mr-2" />{connected ? "Replace worker token" : "Connect worker"}
            </Button>
            {connected && <Button size="sm" variant="outline" disabled={action.isPending}
              onClick={() => confirmRun("Disconnect the worker? Its token stops working immediately and running stages fail at the next check.", "ai_developer_revoke_worker", {})}>
              <Ban className="h-4 w-4 mr-2" />Disconnect
            </Button>}
          </div>
        </CardContent>
        {newToken && (
          <CardContent className="pt-0 pb-4 space-y-2" role="region" aria-label="New worker token">
            <p className="text-sm font-semibold">Worker token (shown once)</p>
            <div className="flex gap-2">
              <Input readOnly value={newToken} className="font-mono text-xs" aria-label="Worker token" onFocus={(e) => e.target.select()} />
              <Button size="sm" variant="outline" type="button" onClick={() => copy(newToken, "token")}><ClipboardCopy className="h-4 w-4 mr-2" />{copied === "token" ? "Copied" : "Copy"}</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setNewToken("")}>Done</Button>
            </div>
            <p className="text-xs text-muted-foreground">On GitHub: your profile Settings → Codespaces → Secrets → New secret named <code>AI_DEV_WORKER_TOKEN</code>, repository access only <code>acts2man/facility-flow-desk</code>. Only its fingerprint is stored here. The token can run queue steps but can never approve a plan or publishing.</p>
          </CardContent>
        )}
      </Card>

      {/* Claude Code session — subscription-safe path for Help & Support engineering threads */}
      <Card className="border-[#e6e9f0] rounded-xl shadow-none">
        <CardContent className="py-4 flex flex-wrap items-start gap-4 justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <Terminal className="w-5 h-5 shrink-0 text-[#3977c7] mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold text-sm">Claude Code session: {session?.connected ? "Connected" : "Not connected"}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {sessionError
                  ? "Session status is unavailable. Apply the ticket-thread migration first."
                  : session?.connected
                    ? "Your Claude Code session can read Help & Support engineering threads and post replies. The CRM never sees a Claude credential."
                    : "Generate a scoped token for your own `claude` CLI to read Help & Support engineering threads and post replies. Subscription-safe: this token authenticates to Supabase only, not to Anthropic."}
              </p>
              {session?.last_used_at && <p className="text-xs text-muted-foreground mt-1">Last used {new Date(session.last_used_at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT.</p>}
              <p className="text-xs text-muted-foreground mt-1">Worker script: <code>scripts/agent/ticket-session.mjs</code>. See <code>docs/agent/UNIFIED_AI_SUPPORT.md</code>.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={connectSession.isPending || Boolean(sessionError)}
              onClick={() => { if (window.confirm(session?.connected ? "Create a new session token? The current token stops working immediately." : "Create a session token? It is shown once; store it in your own shell as $AI_DEV_SESSION_TOKEN.")) connectSession.mutate(); }}>
              <KeyRound className="h-4 w-4 mr-2" />{session?.connected ? "Replace session token" : "Connect Claude Code session"}
            </Button>
            {session?.connected && <Button size="sm" variant="outline" disabled={revokeSession.isPending}
              onClick={() => { if (window.confirm("Disconnect this session? The token stops working immediately.")) revokeSession.mutate(); }}>
              <Ban className="h-4 w-4 mr-2" />Disconnect
            </Button>}
          </div>
        </CardContent>
        {newSessionToken && (
          <CardContent className="pt-0 pb-4 space-y-2" role="region" aria-label="New session token">
            <p className="text-sm font-semibold">Claude Code session token (shown once)</p>
            <div className="flex gap-2">
              <Input readOnly value={newSessionToken} className="font-mono text-xs" aria-label="Session token" onFocus={(e) => e.target.select()} />
              <Button size="sm" variant="outline" type="button" onClick={() => copy(newSessionToken, "session-token")}><ClipboardCopy className="h-4 w-4 mr-2" />{copied === "session-token" ? "Copied" : "Copy"}</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setNewSessionToken("")}>Done</Button>
            </div>
            <p className="text-xs text-muted-foreground">Use in your own shell: <code>export AI_DEV_SESSION_TOKEN=…</code> alongside <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code>. Only a SHA-256 fingerprint is stored here. The token can read engineering threads you own and post replies — nothing else. It is not an Anthropic credential.</p>
          </CardContent>
        )}
        {threads.length > 0 && (
          <CardContent className="pt-0 pb-4">
            <p className="text-xs font-semibold text-[#52698a] uppercase tracking-wide mb-2">Engineering threads</p>
            <div className="space-y-1">
              {threads.map((t) => {
                const statusTone = t.engineering_status === "needs_clarification" ? "attention"
                  : t.engineering_status === "plan_proposed" ? "attention"
                  : t.engineering_status === "in_progress" ? "active"
                  : t.engineering_status === "pr_open" ? "success"
                  : t.engineering_status === "closed" ? "neutral" : "neutral";
                return (
                  <div key={t.id} className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${TONE[statusTone]}`}>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{t.title}</p>
                      <p className="text-[11px] opacity-80 mt-0.5">
                        {t.engineering_status.replace(/_/g, " ")} · {t.module_id || "no module"}
                        {t.protected_review ? " · PROTECTED REVIEW" : ""}
                      </p>
                    </div>
                    {t.ticket_id && <Link to="/support" className="text-[11px] underline opacity-90 hover:opacity-100">Ticket →</Link>}
                    {t.draft_pr_url && <a href={t.draft_pr_url} target="_blank" rel="noopener noreferrer" className="text-[11px] underline opacity-90 hover:opacity-100"><GitPullRequest className="w-3 h-3 inline mr-0.5" />PR</a>}
                  </div>
                );
              })}
            </div>
          </CardContent>
        )}
      </Card>

      <div className="space-y-2"><p className="text-[11px] tracking-[0.13em] font-semibold text-[#64748b] uppercase">Engineering overview</p><div className="grid gap-3 sm:grid-cols-3">
        <Metric label="Worker status" value={ws.label} note={connected ? "Credential connected" : "No worker credential yet"} icon={ServerCog} />
        <Metric label="Assignments" value={jobs.length} note={`${jobs.filter((j) => ["plan_ready", "review_ready"].includes(j.status)).length} waiting for your review`} icon={FileCode2} />
        <Metric label="Model spend" value={formatUsd(totalSpend)} note="Across these assignments; $1.50 cap per paid stage" icon={DollarSign} />
      </div></div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.85fr)]">
        <Card className="overflow-hidden border-[#dfe5ef] rounded-2xl shadow-none">
          <CardHeader className="border-b border-[#e7ebf2] bg-white dark:bg-card">
            <div className="flex items-center gap-3">
              <span className="rounded-lg bg-[#fff3d2] p-2"><Bot className="w-5 h-5 text-[#bd8420]" /></span>
              <div>
                <CardTitle className="text-[17px]">New assignment</CardTitle>
                <p className="text-xs text-muted-foreground mt-1">Explain the outcome you want in everyday language.</p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="pt-5">
            <form onSubmit={prepareDraft} className="space-y-4">
              <div className="grid grid-cols-2 gap-2">
                {[{ value: "feature", label: "Build something" }, { value: "bugfix", label: "Fix a problem" }].map((option) => (
                  <button key={option.value} type="button" onClick={() => setTask((t) => ({ ...t, kind: option.value }))}
                    className={`rounded-lg border px-4 py-3 text-sm font-medium text-left transition-colors ${task.kind === option.value ? "border-primary bg-primary/5 text-foreground" : "border-border hover:bg-muted/50 text-muted-foreground"}`}>
                    <span className="block">{option.label}</span>
                    <span className="block text-xs font-normal mt-1">{option.value === "feature" ? "A feature or improvement" : "An error or unexpected behavior"}</span>
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-area" className="text-sm font-medium">Where in the CRM?</label>
                <select id="ai-task-area" value={task.area} onChange={(e) => setTask((t) => ({ ...t, area: e.target.value }))}
                  className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  {AREAS.map((area) => <option key={area.value} value={area.value}>{area.label}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">Only one non-sensitive CRM area can be changed per task. Billing, payroll, access control and other protected code always need a person.</p>
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-title" className="text-sm font-medium">What should we call it?</label>
                <Input id="ai-task-title" maxLength={120} value={task.title} onChange={(e) => setTask((t) => ({ ...t, title: e.target.value }))} placeholder="Example: Show a due-soon badge on task cards" />
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-description" className="text-sm font-medium">What needs to happen?</label>
                <Textarea id="ai-task-description" className="min-h-[150px]" maxLength={7000} value={task.description}
                  onChange={(e) => setTask((t) => ({ ...t, description: e.target.value }))}
                  placeholder="Tell the developer what's wrong, where you see it, or what you wish the CRM could do..." />
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-acceptance" className="text-sm font-medium">What would success look like? <span className="font-normal text-muted-foreground">(optional)</span></label>
                <Textarea id="ai-task-acceptance" className="min-h-[75px]" maxLength={2500} value={task.acceptance}
                  onChange={(e) => setTask((t) => ({ ...t, acceptance: e.target.value }))} placeholder="Example: Tasks due within 2 days show an amber 'Due soon' badge." />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-muted-foreground">Do not include secrets or resident data: the request is sent to the model.</span>
                <Button className="bg-[#17294c] hover:bg-[#243c68] text-white" type="submit" disabled={!canPrepare || enqueue.isPending || Boolean(queueError)}>
                  {enqueue.isPending ? "Saving..." : "Submit assignment"} <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-lg">How your developer works</CardTitle></CardHeader>
            <CardContent className="pt-2">
              <div className="space-y-4">
                {STEPS.map((step, index) => (
                  <div key={step.key} className="flex gap-3">
                    <div className="flex flex-col items-center gap-1">
                      <span className="h-7 w-7 rounded-full border bg-muted flex items-center justify-center text-xs font-semibold">{index + 1}</span>
                      {index < STEPS.length - 1 && <div className="w-px flex-1 min-h-4 bg-border" />}
                    </div>
                    <div className="pb-1">
                      <p className="font-medium text-sm">{step.label}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{step.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-5 space-y-3">
              <p className="text-sm font-semibold flex items-center gap-2"><LockKeyhole className="w-4 h-4" /> Safety boundaries</p>
              <p className="text-xs text-muted-foreground">Code runs only in sandboxes with no network except the model gateway, no GitHub or Supabase credentials, and a $1.50 budget and 25-minute limit per paid stage.</p>
              <p className="text-xs text-muted-foreground">Protected code (billing, payroll, access control, migrations, the agent itself...) is never changed: such requests stop as "Needs a person".</p>
              <p className="text-xs text-muted-foreground">You approve twice: the plan before any code is written, and the verified change before a draft pull request opens. Nothing is merged or deployed automatically.</p>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="border-[#dfe5ef] rounded-2xl shadow-none">
        <CardHeader className="flex flex-row flex-wrap gap-3 justify-between items-center border-b border-[#e7ebf2]">
          <div>
            <CardTitle className="text-lg">Task workspace</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">Live progress, spend, reviews and activity from the worker. Refreshes every 10 seconds.</p>
          </div>
          <Badge variant="secondary">{jobs.filter((j) => isActive(j.status)).length} running</Badge>
        </CardHeader>
        <CardContent className="pt-5">
          {queueError ? (<p role="alert" className="text-sm text-destructive">Queue is unavailable. Apply the reviewed migration before using this screen.</p>) : jobs.length === 0 ? (
            <div className="text-center py-10">
              <Terminal className="w-8 h-8 text-muted-foreground mx-auto" />
              <p className="mt-3 font-semibold">No assignments yet</p>
              <p className="mt-1 text-sm text-muted-foreground">Submit an assignment above. The worker picks it up when it is running.</p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.3fr)]">
              <div className="space-y-2">
                {jobs.map((item) => (
                  <button type="button" key={item.id} onClick={() => { setSelected(item.id); setCopied(""); setError(""); }}
                    className={`w-full text-left rounded-lg p-3 border ${item.id === current?.id ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                    <span className="font-medium text-sm block truncate">{item.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{item.kind === "bugfix" ? "Bug fix" : "Feature"} · {statusInfo(item.status).label} · {formatUsd(item.cost_usd)}</span>
                  </button>
                ))}
              </div>
              {current && (
                <div className="min-w-0 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{current.title}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{current.kind === "bugfix" ? "Bug fix" : "Feature"} · {AREAS.find((a) => a.value === current.area)?.label ?? current.area} · created {new Date(current.created_at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" type="button" onClick={() => copy(makeBrief(current), "brief")}><ClipboardCopy className="h-4 w-4 mr-2" />{copied === "brief" ? "Copied" : "Copy brief"}</Button>
                      {canRetry(current) && <Button variant="outline" size="sm" type="button" disabled={action.isPending}
                        onClick={() => confirmRun("Start this assignment again with a fresh investigation on the current main?", "ai_developer_retry", { p_job_id: current.id })}><RotateCcw className="h-4 w-4 mr-2" />Retry</Button>}
                      {canCancel(current.status) && <Button variant="outline" size="sm" type="button" disabled={action.isPending}
                        onClick={() => confirmRun("Cancel this assignment? A running stage stops within about a minute. Spend so far is kept.", "ai_developer_cancel", { p_job_id: current.id })}><XCircle className="h-4 w-4 mr-2" />Cancel</Button>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StatusPill status={current.status} />
                    <span>Spend: {formatUsd(current.cost_usd)}</span>
                    {isTrustedPrUrl(current.draft_pr_url) &&
                      <a href={current.draft_pr_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline font-medium text-foreground"><GitPullRequest className="h-3.5 w-3.5" />Open draft pull request</a>}
                  </div>
                  <Progress status={current.status} />
                  {current.error_summary && <p role="alert" className="text-sm text-destructive flex gap-2"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />{current.error_summary}</p>}

                  {plan && (plan.summary || plan.files.length > 0) && (
                    <section className="rounded-lg border border-[#dfe5ef] bg-[#f8fafc] dark:bg-muted/20 p-3 space-y-3" aria-label="Investigation plan review">
                      <p className="text-sm font-semibold">Investigation plan</p>
                      {plan.summary && <p className="text-sm whitespace-pre-wrap">{plan.summary}</p>}
                      {plan.probableCause && <Section title="Probable cause"><p className="text-sm">{plan.probableCause}</p></Section>}
                      {plan.files.length > 0 && <Section title="Files to change"><ul className="text-xs space-y-0.5">{plan.files.map((f) => <li key={f.path}><code>{f.path}</code>{f.isNew ? " (new)" : ""} — {f.reason}</li>)}</ul></Section>}
                      {plan.tests.length > 0 && <Section title="New tests"><ul className="text-xs space-y-0.5">{plan.tests.map((t) => <li key={t.path}><code>{t.path}</code> — {t.description}</li>)}</ul></Section>}
                      {plan.plan.length > 0 && <Section title="Steps"><ol className="text-xs list-decimal pl-4 space-y-0.5">{plan.plan.map((p, i) => <li key={i}>{p}</li>)}</ol></Section>}
                      {plan.risks.length > 0 && <Section title="Risks"><ul className="text-xs list-disc pl-4 space-y-0.5">{plan.risks.map((r, i) => <li key={i}>{r}</li>)}</ul></Section>}
                      {(plan.database.length > 0 || plan.permissions.length > 0) && <Section title="Touches (read only unless listed above)"><p className="text-xs">{[...plan.database, ...plan.permissions.map((p) => `gate ${p}`)].join(" · ")}</p></Section>}
                      {plan.protectedHits.length > 0 && <Section title="Protected files (cannot be changed here)"><p className="text-xs text-destructive">{plan.protectedHits.join(", ")}</p></Section>}
                      {plan.allowedPaths.length > 0 && <p className="text-xs text-muted-foreground">Approved scope if you approve: {plan.allowedPaths.length} file(s); budget {formatUsd(plan.budget)}; task fingerprint <code>{plan.taskHash}</code>.</p>}
                      {canApprovePlan(current) && (
                        <div className="space-y-2 pt-1">
                          <p className="text-xs text-muted-foreground">Approving lets the worker write code for exactly these files, run tests and verify. It does not publish, merge or deploy anything.</p>
                          <Button size="sm" className="bg-[#17294c] text-white" disabled={action.isPending}
                            onClick={() => confirmRun("Approve this plan for implementation? No code will be merged or deployed automatically.", "ai_developer_approve_plan", { p_job_id: current.id, p_task_sha256: current.scoped_task_sha256 })}>
                            {action.isPending ? "Approving..." : "Approve plan"}
                          </Button>
                        </div>
                      )}
                    </section>
                  )}

                  {verified && verified.files.length > 0 && (
                    <section className="rounded-lg border border-[#dfe5ef] p-3 space-y-3" aria-label="Verified change review">
                      <p className="text-sm font-semibold flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-[#1f7a43]" />Verified change</p>
                      <p className="text-xs text-muted-foreground">{verified.totals.files} file(s), +{verified.totals.added} / −{verified.totals.deleted} lines on main <code>{verified.base}</code>. Verified tree <code>{verified.tree}</code>{verified.branch ? <> → branch <code>{verified.branch}</code></> : null}.</p>
                      <ul className="text-xs space-y-0.5">{verified.files.map((f) => <li key={f.path}><code>{f.path}</code> <span className="text-muted-foreground">{f.status} +{f.added} −{f.deleted}</span></li>)}</ul>
                      <div className="flex flex-wrap gap-1.5">{verified.checks.map((c) => <span key={c.step} className={`rounded-md border px-2 py-0.5 text-[11px] ${c.ok ? TONE.success : TONE.error}`}>{c.ok ? "✓" : "✗"} {c.step}</span>)}</div>
                      {canApprovePublish(current) && (
                        <div className="space-y-2 pt-1">
                          <p className="text-xs text-muted-foreground">Approving opens a DRAFT pull request containing exactly this verified tree. Review it and its Netlify preview on GitHub; merging stays your decision.</p>
                          <Button size="sm" className="bg-[#17294c] text-white" disabled={action.isPending}
                            onClick={() => confirmRun(`Open a draft pull request for verified tree ${verified.tree}? Nothing will be merged or deployed.`, "ai_developer_approve_publish", { p_job_id: current.id, p_tree_sha: current.verified_tree_sha })}>
                            <GitPullRequest className="h-4 w-4 mr-2" />{action.isPending ? "Approving..." : "Approve draft pull request"}
                          </Button>
                        </div>
                      )}
                    </section>
                  )}

                  <div className="border rounded-md p-3 space-y-2">
                    <p className="text-xs font-semibold">Agent activity</p>
                    {events.length === 0 ? <p className="text-xs text-muted-foreground">{current.status === "queued" ? (ws.online ? "Waiting to be picked up." : "Waiting for the worker to come online.") : "No activity recorded yet."}</p> :
                      events.map((event) => (
                        <p key={event.id} className={`text-xs ${["failed", "critical", "blocked"].includes(event.status) ? "text-destructive" : "text-muted-foreground"}`}>
                          <span className="tabular-nums">{new Date(event.created_at).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })}</span>{" "}
                          <strong>{event.stage} / {event.status}</strong>: {event.message}
                        </p>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

        </div>
      </details>
        </TabsContent>
      </Tabs>

      <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2">
        <CheckCircle2 className="h-4 w-4" /> Repository and system links
        <a href="https://github.com/acts2man/facility-flow-desk/pulls" target="_blank" rel="noopener noreferrer" className="ml-auto underline">GitHub pull requests</a>
        <Link to="/system-health" className="underline">System health</Link>
      </div>
    </div>
  );
}
