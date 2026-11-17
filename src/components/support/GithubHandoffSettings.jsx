// Admin settings for the CRM -> GitHub engineering handoff (kill switch + who may speak for GitHub). No secret is entered here:
// the GitHub App key and webhook secret live in Supabase function secrets (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md).
import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Github } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { fetchAssessConfig, setAssessConfig, fetchImplementConfig, setImplementConfig } from "@/lib/aiDeveloperAssessmentApi";

function AssessmentControls() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ai-dev-assess-config"], queryFn: fetchAssessConfig });
  const [limit, setLimit] = useState("");
  useEffect(() => { if (q.data && limit === "") setLimit(String(q.data.assess_max_per_day ?? 6)); }, [q.data, limit]);
  const save = useMutation({
    mutationFn: (enabled) => setAssessConfig({ enabled, maxPerDay: Number(limit) >= 0 ? Number(limit) : null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ai-dev-assess-config"] }),
  });
  if (q.isError || !q.data) return null;
  const c = q.data;
  return (
    <div className="rounded border border-slate-200 p-3 space-y-2">
      <p className="text-sm font-medium">Assess new support tickets automatically</p>
      <p className="text-xs text-muted-foreground">
        When on, an eligible ticket becomes an assessment assignment on GitHub without you translating it: the run reads the ticket, investigates the code and the schema,
        and posts what the reporter is trying to achieve, what kind of request it is, the regression risks, and the requirements with acceptance criteria. An assessment
        changes no file - you decide what, if anything, is built. A ticket whose own text still looks personal after redaction is never sent; it is recorded instead.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={c.assess_enabled ? "default" : "outline"} disabled={save.isPending || !c.handoff_enabled}
          onClick={() => save.mutate(!c.assess_enabled)}>
          {c.assess_enabled ? "Automatic assessment is ON - switch off" : "Automatic assessment is OFF - switch on"}
        </Button>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          At most
          <Input className="h-7 w-16" value={limit} inputMode="numeric" onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ""))} />
          per day
        </label>
        <span className="text-xs text-slate-600">{c.used_today} used today, {c.waiting} ticket(s) with no assessment yet.</span>
      </div>
      {!c.handoff_enabled && <p className="text-xs text-amber-700">Switch the GitHub handoff on first.</p>}
      {save.isError && <p className="text-xs text-rose-700">{save.error?.message || "Could not save."}</p>}
      <p className="text-[11px] text-slate-500">
        The dispatcher runs from the pg_cron job <code>ai-dev-assess-tickets</code>, which is registered inactive: it does nothing until it is activated, whatever this switch says.
      </p>
    </div>
  );
}

function ImplementControls() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ai-dev-implement-config"], queryFn: fetchImplementConfig });
  const [limit, setLimit] = useState("");
  useEffect(() => { if (q.data && limit === "") setLimit(String(q.data.implement_max_per_day ?? 2)); }, [q.data, limit]);
  const save = useMutation({
    mutationFn: (patch) => setImplementConfig({ enabled: patch.enabled ?? q.data.implement_enabled, maxPerDay: Number(limit) >= 0 ? Number(limit) : null, ...patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ai-dev-implement-config"] }),
  });
  if (q.isError || !q.data) return null;
  const c = q.data;
  return (
    <div className="rounded border border-slate-200 p-3 space-y-2">
      <p className="text-sm font-medium">Build the eligible assessments automatically</p>
      <p className="text-xs text-muted-foreground">
        When on, an assessment that asks for a code change and carries acceptance criteria and the evidence behind them becomes an implementation assignment with no
        approval click: the run implements it, writes the tests, repairs its own failures and opens a DRAFT pull request. It is refused for anything the assessment
        marked as protected, for a low-confidence assessment, and for one that still has open questions - those wait for you. A draft pull request cannot merge.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={c.implement_enabled ? "default" : "outline"} disabled={save.isPending || !c.handoff_enabled}
          onClick={() => save.mutate({ enabled: !c.implement_enabled })}>
          {c.implement_enabled ? "Automatic implementation is ON - switch off" : "Automatic implementation is OFF - switch on"}
        </Button>
        <label className="text-xs text-slate-700 flex items-center gap-1">
          At most
          <Input className="h-7 w-16" value={limit} inputMode="numeric" onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ""))} />
          per day
        </label>
        <span className="text-xs text-slate-600">{c.used_today} sent today, {c.eligible_now} assessment(s) eligible now.</span>
      </div>
      <label className="flex items-start gap-2 text-xs text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={!!c.implement_release_auto} disabled={save.isPending || !c.release_enabled}
          onChange={(e) => save.mutate({ releaseAuto: e.target.checked })} />
        <span>
          Let these pull requests be considered for automatic release. The gate above still decides for itself, check by check, and never releases protected work.
          {!c.release_enabled && <b> Switch automatic release on first.</b>}
        </span>
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={!!c.report_to_reporter} disabled={save.isPending}
          onChange={(e) => save.mutate({ reportToReporter: e.target.checked })} />
        <span>Tell the person who filed the ticket when the fix ships. Off by default: progress is recorded as internal notes either way, and at most one reply ever reaches the reporter.</span>
      </label>
      {!c.handoff_enabled && <p className="text-xs text-amber-700">Switch the GitHub handoff on first.</p>}
      {save.isError && <p className="text-xs text-rose-700">{save.error?.message || "Could not save."}</p>}
    </div>
  );
}

function ReleaseControls() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["gh-release-state"], queryFn: async () => { const { data, error } = await supabase.rpc("ai_developer_github_release_get"); if (error) throw error; return data; } });
  const act = useMutation({
    mutationFn: async (fn) => { const { error } = fn === "resume" ? await supabase.rpc("ai_developer_github_release_resume") : await supabase.rpc("ai_developer_github_release_set", { p_enabled: fn === "on" }); if (error) throw error; },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["gh-release-state"] }),
  });
  if (q.isError || !q.data) return null;
  const r = q.data;
  return (
    <div className="rounded border border-slate-200 p-3 space-y-2">
      <p className="text-sm font-medium">Automatic release (independent GitHub gate)</p>
      <p className="text-xs text-muted-foreground">Off by default. When on, a pull request you ticked "Allow automatic release" for may merge without a click if it is test-only or an allow-listed small fix and every check passes for its exact commit. After a merge the gate verifies the deployment and the live application; a failure pauses all automatic merging until you resume it here. Setup: docs/agent/AUTO_RELEASE.md.</p>
      {r.paused && <p className="rounded border border-rose-300 bg-rose-50 p-2 text-xs text-rose-900"><b>Paused.</b> {r.paused_reason || "A deployment or health check failed."} Nothing will merge automatically until you resume.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={r.release_enabled ? "default" : "outline"} disabled={act.isPending} onClick={() => act.mutate(r.release_enabled ? "off" : "on")}>{r.release_enabled ? "Automatic release is ON - switch off" : "Automatic release is OFF - switch on"}</Button>
        {r.paused && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("resume")}>Resume after checking the site</Button>}
        {act.isError && <span className="text-xs text-rose-700">{act.error?.message || "Could not save."}</span>}
      </div>
    </div>
  );
}

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$/;

export default function GithubHandoffSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["gh-handoff-config"], queryFn: async () => { const { data, error } = await supabase.rpc("ai_developer_github_get_config"); if (error) throw error; return data; } });
  const [enabled, setEnabled] = useState(false);
  const [issuer, setIssuer] = useState("");
  const [agents, setAgents] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { if (q.data) { setEnabled(!!q.data.enabled); setIssuer(q.data.issuer_login || ""); setAgents((q.data.agent_logins || []).join(", ")); } }, [q.data]);
  const list = agents.split(",").map((s) => s.trim()).filter(Boolean);
  const problem = enabled && (!LOGIN.test(issuer) || list.length === 0 || list.some((a) => !LOGIN.test(a)) || list.some((a) => a.toLowerCase() === issuer.toLowerCase()))
    ? "Enter the CRM GitHub App login (for example my-crm-app[bot]) and the GitHub login your Claude Code scheduled task acts as. They must differ." : "";
  const save = useMutation({
    mutationFn: async () => { const { error } = await supabase.rpc("ai_developer_github_set_config", { p_enabled: enabled, p_issuer: issuer.trim() || null, p_agents: list }); if (error) throw error; },
    onSuccess: () => { setMsg("Saved."); qc.invalidateQueries({ queryKey: ["gh-handoff-config"] }); },
    onError: (e) => setMsg(e?.message || "Could not save. Is the GitHub handoff migration deployed?"),
  });
  if (q.isError) return null;
  return (
    <div className="rounded-lg border p-4 space-y-3">
      <div className="flex items-center gap-2"><Github className="h-4 w-4" /><p className="font-semibold text-sm">Claude Code via GitHub (scheduled task handoff)</p></div>
      <p className="text-xs text-muted-foreground">When switched on, an approved, redacted engineering assignment becomes a private GitHub issue that your own Claude Code scheduled task picks up. The CRM holds no Anthropic credential. Setup steps: docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md.</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />Handoff switched on</label>
      <div className="grid gap-2 sm:grid-cols-2">
        <div><label className="text-xs font-medium">CRM GitHub App login (creates the issues)</label><Input value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="care-hub-crm[bot]" /></div>
        <div><label className="text-xs font-medium">Claude Code run's GitHub login(s) (may report progress)</label><Input value={agents} onChange={(e) => setAgents(e.target.value)} placeholder="acts2man" /></div>
      </div>
      {problem && <p className="text-xs text-rose-700">{problem}</p>}
      <ReleaseControls />
      <AssessmentControls />
      <ImplementControls />
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => { setMsg(""); save.mutate(); }} disabled={save.isPending || Boolean(problem)}>{save.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}Save</Button>
        {msg && <span className="text-xs text-slate-700">{msg}</span>}
      </div>
    </div>
  );
}
