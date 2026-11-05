import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Activity, ArrowRight, Bot, CheckCircle2, CircleDashed, ClipboardCopy,
  GitPullRequest, LockKeyhole, PlayCircle, ShieldCheck, Terminal, Workflow, Clock3, FileCode2, ServerCog, AlertTriangle,
} from "lucide-react";

const STEPS = [
  { key: "investigate", label: "Investigate", detail: "Map the code and prepare a scoped implementation plan." },
  { key: "approve", label: "Approve plan", detail: "You review scope, permissions, tests and estimated spend." },
  { key: "implement", label: "Build & test", detail: "A credential-isolated worker writes code and runs tests." },
  { key: "verify", label: "Verify", detail: "An independent worker checks the change and security rules." },
  { key: "publish", label: "Draft PR", detail: "You explicitly authorize publishing for review." },
];

const AREAS = [
  { value: "dashboard_ui", label: "Dashboard" },
  { value: "resident_ui", label: "Residents" },
  { value: "facility_ui", label: "Facilities" },
  { value: "task_ui", label: "Tasks" },
  { value: "reports_ui", label: "Reports" },
];
const INITIAL_TASK = { title: "", description: "", kind: "feature", area: "dashboard_ui", acceptance: "" };

function makeBrief(task) {
  return [
    "# AI Developer assignment",
    "",
    `Type: ${task.kind === "bugfix" ? "Bug fix" : "Feature"}`,
    `Area: ${AREAS.find((a) => a.value === task.area)?.label || "Dashboard"}`,
    `Title: ${task.title.trim()}`,
    "",
    "## Request",
    task.description.trim(),
    "",
    "## How I will know it works",
    task.acceptance.trim() || "Investigate first, propose acceptance criteria and wait for approval.",
    "",
    "## Required safeguards",
    "- Investigate the existing CRM before proposing changes.",
    "- Do not touch production data, resident records, billing or access controls.",
    "- Respect the approved file scope; escalate protected changes for separate review.",
    "- Run relevant tests and independent verification.",
    "- Prepare a draft pull request; never auto-merge or deploy.",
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

/**
 * Owner-only frontend. This page does NOT run an agent, hold secrets, call a
 * production API, or persist tasks. A future authenticated service must enforce
 * authorization on the server and own all queue/worker operations.
 */
export default function AIDeveloper() {
  const { actualUser, isImpersonating } = useAuth();
  const owner = !isImpersonating && actualUser?.role === "admin";
  const [task, setTask] = useState(INITIAL_TASK);
  const qc = useQueryClient();
  const [selected, setSelected] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const canPrepare = task.title.trim().length >= 5 && task.description.trim().length >= 15;
  const { data: jobs = [], error: queueError } = useQuery({
    queryKey: ["ai-dev-jobs", actualUser?.id],
    enabled: owner,
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_developer_job")
        .select("id,kind,area,title,description,acceptance,status,cost_usd,draft_pr_url,error_summary,plan_summary,created_at")
        .order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 10000,
  });
  const current = jobs.find((job) => job.id === selected) || jobs[0] || null;
  const { data: events = [] } = useQuery({
    queryKey: ["ai-dev-events", current?.id],
    enabled: owner && Boolean(current?.id),
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_developer_event")
        .select("id,stage,status,message,created_at")
        .eq("job_id", current.id).order("created_at").limit(200);
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 10000,
  });
  const approve = useMutation({
    mutationFn: async (jobId) => {
      const { data, error } = await supabase.from("ai_developer_job")
        .update({ status: "approved" })
        .eq("id", jobId).eq("status", "plan_ready")
        .select("id").maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("The plan changed or you no longer have permission to approve it.");
    },
    onSuccess: () => {
      setError("");
      qc.invalidateQueries({ queryKey: ["ai-dev-jobs"] });
    },
    onError: (err) => setError(err.message || "Could not approve this plan."),
  });
  const enqueue = useMutation({
    mutationFn: async (input) => {
      const { data, error } = await supabase.from("ai_developer_job")
        .insert({ kind: input.kind, area: input.area, title: input.title.trim(), description: input.description.trim(), acceptance: input.acceptance.trim() })
        .select("id").single();
      if (error) throw error;
      return data;
    },
    onSuccess: (job) => {
      setSelected(job.id);
      setTask(INITIAL_TASK);
      setError("");
      setCopied(false);
      qc.invalidateQueries({ queryKey: ["ai-dev-jobs"] });
    },
    onError: () => setError("Could not save assignment. Check that the queue migration is deployed and your account is an administrator."),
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

  const prepareDraft = (event) => {
    event.preventDefault();
    setError("");
    if (!canPrepare) { setError("Add a title and describe what should change before preparing the task."); return; }
    enqueue.mutate(task);
  };

  const copyBrief = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(makeBrief(current));
      setCopied(true);
      setError("");
    } catch {
      setError("Clipboard access was blocked. Select the task brief below and copy it manually.");
    }
  };

  return (
    <div className="w-full max-w-[1440px] mx-auto py-1 space-y-6 text-[#12213a] dark:text-foreground">
      <div className="flex flex-wrap gap-4 justify-between items-start pt-5">
        <div>
          <h1 className="text-[23px] font-bold tracking-tight">AI Developer</h1>
          <p className="mt-1 text-sm text-[#7183a3] dark:text-muted-foreground max-w-2xl">
            Describe what needs fixing or building. Review the plan, watch the checks,
            and approve code changes before anything reaches your CRM.
          </p>
        </div>
        <Badge variant="outline" className="gap-2 px-3 py-2 text-xs border-[#dfe5ef] bg-white dark:bg-card">
          <CircleDashed className="h-3.5 w-3.5" /> Worker connection pending
        </Badge>
      </div>

      <div className="rounded-xl border border-[#e6e9f0] bg-white dark:bg-card px-4 py-3 flex items-start gap-3">
        <ServerCog className="w-5 h-5 shrink-0 text-[#b07f22] mt-0.5" />
        <div>
          <p className="font-semibold text-sm">Job queue is configured; execution service is not online</p>
          <p className="text-sm text-muted-foreground mt-1">
            This dashboard saves your assignments to an administrator-restricted queue after its migration is deployed. The execution worker is not connected yet. Saving a task does not run Claude or change code. Never include passwords, credentials, or resident information in assignments.
          </p>
        </div>
      </div>

      <div className="space-y-2"><p className="text-[11px] tracking-[0.13em] font-semibold text-[#64748b] uppercase">Engineering overview</p><div className="grid gap-3 sm:grid-cols-3">
        <Metric label="Worker status" value="Not connected" note="Secure execution host required" icon={ServerCog} />
        <Metric label="Assignments" value={jobs.length} note="Saved engineering requests" icon={FileCode2} />
        <Metric label="Review control" value="Manual" note="No automatic merges or deployments" icon={ShieldCheck} />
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
                {[
                  { value: "feature", label: "Build something" },
                  { value: "bugfix", label: "Fix a problem" },
                ].map((option) => (
                  <button key={option.value} type="button" onClick={() => setTask((t) => ({ ...t, kind: option.value }))}
                    className={`rounded-lg border px-4 py-3 text-sm font-medium text-left transition-colors ${task.kind === option.value ? "border-primary bg-primary/5 text-foreground" : "border-border hover:bg-muted/50 text-muted-foreground"}`}>
                    <span className="block">{option.label}</span>
                    <span className="block text-xs font-normal mt-1">{option.value === "feature" ? "A feature or improvement" : "An error or unexpected behavior"}</span>
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-area" className="text-sm font-medium">Where in the CRM?</label>
                <select id="ai-task-area" value={task.area}
                  onChange={(e) => setTask((t) => ({ ...t, area: e.target.value }))}
                  className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  {AREAS.map((area) => <option key={area.value} value={area.value}>{area.label}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">Only one approved, non-sensitive CRM area can be changed per task. Protected code requires separate review.</p>
              </div>
              <div className="space-y-2">
                <label htmlFor="ai-task-title" className="text-sm font-medium">What should we call it?</label>
                <Input id="ai-task-title" maxLength={120} value={task.title} onChange={(e) => setTask((t) => ({ ...t, title: e.target.value }))}
                  placeholder="Example: Fix BCC email attachments" />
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
                  onChange={(e) => setTask((t) => ({ ...t, acceptance: e.target.value }))}
                  placeholder="Example: BCC recipients receive the same PDF attachment as To recipients." />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-muted-foreground">Do not include secrets or resident data.</span>
                <Button className="bg-[#17294c] hover:bg-[#243c68] text-white" type="submit" disabled={!canPrepare || enqueue.isPending || Boolean(queueError)}>{enqueue.isPending ? "Saving..." : "Submit assignment"} <ArrowRight className="w-4 h-4 ml-2" /></Button>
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
              <p className="text-xs text-muted-foreground">The future worker must run on a separate isolated server. The browser will never receive its Anthropic or GitHub credentials.</p>
              <p className="text-xs text-muted-foreground">Protected code and database changes require elevated review. Publishing remains a separate owner decision.</p>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="border-[#dfe5ef] rounded-2xl shadow-none">
        <CardHeader className="flex flex-row flex-wrap gap-3 justify-between items-center border-b border-[#e7ebf2]">
          <div>
            <CardTitle className="text-lg">Task workspace</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">Persisted assignments and worker events. Processing remains disabled until a secure worker is deployed.</p>
          </div>
          <Badge variant="secondary">Queued jobs</Badge>
        </CardHeader>
        <CardContent className="pt-5">
          {queueError ? (<p role="alert" className="text-sm text-destructive">Queue is unavailable. Apply the reviewed migration before using this screen.</p>) : jobs.length === 0 ? (
            <div className="text-center py-10">
              <Terminal className="w-8 h-8 text-muted-foreground mx-auto" />
              <p className="mt-3 font-semibold">No assignments saved</p>
              <p className="mt-1 text-sm text-muted-foreground">Save an assignment above. It will wait for the worker to be connected.</p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.3fr)]">
              <div className="space-y-2">
                {jobs.map((item) => (
                  <button type="button" key={item.id} onClick={() => { setSelected(item.id); setCopied(false); setError(""); }}
                    className={`w-full text-left rounded-lg p-3 border ${item.id === selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                    <span className="font-medium text-sm block truncate">{item.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{item.kind === "bugfix" ? "Bug fix" : "Feature"} · {item.status}</span>
                  </button>
                ))}
              </div>
              {current && (
                <div className="min-w-0 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold">{current.title}</p>
                    <Button variant="outline" size="sm" type="button" onClick={copyBrief}>
                      <ClipboardCopy className="h-4 w-4 mr-2" /> {copied ? "Copied" : "Copy brief"}
                    </Button>
                  </div>
                  <textarea readOnly aria-label="Prepared assignment brief" value={makeBrief(current)}
                    className="w-full min-h-[230px] rounded-md border bg-muted/20 p-3 text-xs font-mono text-foreground" />
                  {current.plan_summary && (
                    <section className="rounded-lg border border-[#dfe5ef] bg-[#f8fafc] p-3 space-y-2" aria-label="Investigation plan review">
                      <p className="text-xs font-semibold uppercase tracking-wide text-[#52698a]">Investigation summary</p>
                      <p className="text-sm whitespace-pre-wrap">{current.plan_summary}</p>
                      {current.status === "plan_ready" && (
                        <div className="space-y-2 pt-2">
                          <p className="text-xs text-muted-foreground">Approving authorizes the bounded implementation stage. Review the scope and activity log first. This does not authorize merging or deployment.</p>
                          <Button size="sm" className="bg-[#17294c] text-white"
                            disabled={approve.isPending}
                            onClick={() => {
                              if (window.confirm("Approve this investigation plan for implementation? No code will be merged or deployed automatically.")) approve.mutate(current.id);
                            }}>
                            {approve.isPending ? "Approving..." : "Approve plan"}
                          </Button>
                        </div>
                      )}
                    </section>
                  )}
                  <div className="flex flex-wrap gap-2 items-center text-xs text-muted-foreground">
                    <Badge variant="outline">{current.status}</Badge>
                    <span>Spend: ${Number(current.cost_usd ?? 0).toFixed(4)} USD</span>
                    {typeof current.draft_pr_url === "string" && /^https:\/\/github\.com\/acts2man\/facility-flow-desk\/pull\/\d+$/.test(current.draft_pr_url) &&
                      <a href={current.draft_pr_url} target="_blank" rel="noopener noreferrer" className="underline">Open draft pull request</a>}
                  </div>
                  {current.error_summary && <p role="alert" className="text-xs text-destructive">{current.error_summary}</p>}
                  {events.length > 0 && <div className="border rounded-md p-3 space-y-2">
                    <p className="text-xs font-semibold">Agent activity</p>
                    {events.map(event => <p key={event.id} className="text-xs text-muted-foreground">
                      <strong>{event.stage} / {event.status}</strong>: {event.message}
                    </p>)}
                  </div>}
                  <p className="text-xs text-muted-foreground">The assignment is saved, but no agent will run until the isolated worker and approval service are connected.</p>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-5 flex flex-wrap items-center gap-4 justify-between">
          <div className="flex gap-3 items-center">
            <GitPullRequest className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="text-sm font-semibold">Engineering approvals</p>
              <p className="text-xs text-muted-foreground">Draft pull requests are reviewed in GitHub until the approval backend is connected.</p>
            </div>
          </div>
          <Button variant="outline" asChild><a href="https://github.com/acts2man/facility-flow-desk/pulls" target="_blank" rel="noopener noreferrer">
            View GitHub PRs <ArrowRight className="w-4 h-4 ml-2" />
          </a></Button>
        </CardContent>
      </Card>

      <div className="text-xs text-muted-foreground flex items-center gap-2">
        <CheckCircle2 className="h-4 w-4" /> No auto-merge, no auto-deploy, no direct browser access to the sandbox.
        <PlayCircle className="w-4 h-4 ml-2" /> Execution disabled until backend connection.
        <Link to="/system-health" className="ml-auto underline">System health</Link>
      </div>
    </div>
  );
}
