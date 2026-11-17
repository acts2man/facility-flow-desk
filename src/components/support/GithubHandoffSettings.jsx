// Admin settings for the CRM -> GitHub engineering handoff (kill switch + who may speak for GitHub). No secret is entered here:
// the GitHub App key and webhook secret live in Supabase function secrets (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md).
import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Github } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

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
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => { setMsg(""); save.mutate(); }} disabled={save.isPending || Boolean(problem)}>{save.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}Save</Button>
        {msg && <span className="text-xs text-slate-700">{msg}</span>}
      </div>
    </div>
  );
}
