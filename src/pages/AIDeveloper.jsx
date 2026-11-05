import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Activity, ArrowRight, Bot, CheckCircle2, CircleDashed, ClipboardCopy,
  GitPullRequest, LockKeyhole, PlayCircle, ShieldCheck, Terminal, Workflow,
} from "lucide-react";

const STEPS = [
  { key: "investigate", label: "Investigate", detail: "Map the code and prepare a scoped implementation plan." },
  { key: "approve", label: "Approve plan", detail: "You review scope, permissions, tests and estimated spend." },
  { key: "implement", label: "Build & test", detail: "A credential-isolated worker writes code and runs tests." },
  { key: "verify", label: "Verify", detail: "An independent worker checks the change and security rules." },
  { key: "publish", label: "Draft PR", detail: "You explicitly authorize publishing for review." },
];

const INITIAL_TASK = { title: "", description: "", kind: "feature", acceptance: "" };

function makeBrief(task) {
  return [
    "# AI Developer assignment",
    "",
    `Type: ${task.kind === "bugfix" ? "Bug fix" : "Feature"}`,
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
    <Card className="border-border/70">
      <CardContent className="p-4 flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground">{value}</p>
          <p className="mt-1 text-xs text-muted-foreground">{note}</p>
        </div>
        <span className="rounded-lg bg-muted p-2"><Icon className="h-4 w-4 text-muted-foreground" /></span>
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
  const [drafts, setDrafts] = useState([]);
  const [selected, setSelected] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const canPrepare = task.title.trim().length >= 5 && task.description.trim().length >= 15;
  const current = useMemo(() => drafts.find((d) => d.id === selected) || null, [drafts, selected]);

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
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setDrafts((items) => [{ id, ...task, brief: makeBrief(task), createdAt: new Date().toISOString() }, ...items]);
    setSelected(id);
    setTask(INITIAL_TASK);
    setCopied(false);
  };

  const copyBrief = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.brief);
      setCopied(true);
      setError("");
    } catch {
      setError("Clipboard access was blocked. Select the task brief below and copy it manually.");
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-7 space-y-6">
      <div className="flex flex-wrap gap-4 justify-between items-start">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-widest font-semibold text-muted-foreground">
            <Bot className="h-4 w-4" /> Engineering workspace
          </div>
          <h1 className="text-3xl font-bold tracking-tight mt-2">AI Developer</h1>
          <p className="mt-2 text-sm text-muted-foreground max-w-2xl">
            Describe what needs fixing or building. Review the plan, watch the checks,
            and approve code changes before anything reaches your CRM.
          </p>
        </div>
        <Badge variant="outline" className="gap-2 px-3 py-2 text-xs">
          <CircleDashed className="h-3.5 w-3.5" /> Worker connection pending
        </Badge>
      </div>

      <div className="rounded-xl border border-amber-300/60 bg-amber-50/70 dark:bg-amber-950/20 dark:border-amber-900 px-4 py-3 flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 shrink-0 text-amber-700 dark:text-amber-300 mt-0.5" />
        <div>
          <p className="font-semibold text-sm">Dashboard foundation — not connected to execution yet</p>
          <p className="text-sm text-muted-foreground mt-1">
            This version prepares task briefs locally in this page only. It does not submit work,
            save to a database, run Claude, use your API key, or publish code.
            Closing or refreshing this page clears your drafts. A secure backend queue is the next step.
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Metric label="Worker status" value="Offline" note="No background runner connected" icon={Activity} />
        <Metric label="Tasks prepared" value={drafts.length} note="Temporary drafts in this page" icon={Workflow} />
        <Metric label="Approval policy" value="Manual" note="No automatic merges or deployments" icon={ShieldCheck} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(300px,0.9fr)]">
        <Card className="overflow-hidden">
          <CardHeader className="border-b bg-muted/20">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-primary/10 p-2"><Bot className="w-5 h-5 text-primary" /></span>
              <div>
                <CardTitle className="text-lg">New assignment</CardTitle>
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
                <span className="text-xs text-muted-foreground">No credentials or resident data are sent.</span>
                <Button type="submit" disabled={!canPrepare}>Prepare task brief <ArrowRight className="w-4 h-4 ml-2" /></Button>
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

      <Card>
        <CardHeader className="flex flex-row flex-wrap gap-3 justify-between items-center border-b">
          <div>
            <CardTitle className="text-lg">Task workspace</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">Drafts created in this browser tab, not an active job queue.</p>
          </div>
          <Badge variant="secondary">Local drafts only</Badge>
        </CardHeader>
        <CardContent className="pt-5">
          {drafts.length === 0 ? (
            <div className="text-center py-10">
              <Terminal className="w-8 h-8 text-muted-foreground mx-auto" />
              <p className="mt-3 font-semibold">No assignments prepared</p>
              <p className="mt-1 text-sm text-muted-foreground">Create an assignment above to generate a clear engineering brief.</p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.3fr)]">
              <div className="space-y-2">
                {drafts.map((item) => (
                  <button type="button" key={item.id} onClick={() => { setSelected(item.id); setCopied(false); setError(""); }}
                    className={`w-full text-left rounded-lg p-3 border ${item.id === selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                    <span className="font-medium text-sm block truncate">{item.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{item.kind === "bugfix" ? "Bug fix" : "Feature"} · Prepared, not submitted</span>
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
                  <textarea readOnly aria-label="Prepared assignment brief" value={current.brief}
                    className="w-full min-h-[230px] rounded-md border bg-muted/20 p-3 text-xs font-mono text-foreground" />
                  <p className="text-xs text-muted-foreground">Copying the brief does not start the agent. Task submission will be enabled only after the secure worker connection is reviewed.</p>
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
