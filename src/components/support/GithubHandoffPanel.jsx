// CRM -> GitHub engineering handoff, inside the engineering thread. Admin-only.
// The administrator reviews the exact (redacted) GitHub issue text, edits the report if needed, and approves a hash of what they saw.
// Status shown here is only what the database recorded from verified GitHub events - see src/lib/aiDeveloperGithub.js.
import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Loader2, Github, RefreshCw, ShieldAlert, ExternalLink } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { callHandoff } from "@/lib/aiDeveloperGithubApi";
import { describeLink, availableKinds, KIND_TEXT } from "@/lib/aiDeveloperGithub";
import { formatTimestamp } from "@/lib/dates";

const TONE = { rose: "bg-rose-100 text-rose-900 border-rose-300", emerald: "bg-emerald-50 text-emerald-800 border-emerald-200", amber: "bg-amber-50 text-amber-800 border-amber-200", slate: "bg-slate-100 text-slate-700 border-slate-200" };

const call = callHandoff;

export default function GithubHandoffPanel({ thread, compactFollowup = false }) {
  const qc = useQueryClient();
  const [dlg, setDlg] = useState(null);       // { kind, report, preview, error }
  const [msg, setMsg] = useState("");

  const cfgQ = useQuery({ queryKey: ["gh-handoff-config"], queryFn: async () => { const { data, error } = await supabase.rpc("ai_developer_github_get_config"); if (error) throw error; return data; } });
  const linksQ = useQuery({
    queryKey: ["gh-handoff-links", thread.id], refetchInterval: 20000,
    queryFn: async () => { const { data, error } = await supabase.rpc("ai_developer_github_status", { p_thread_id: thread.id }); if (error) throw error; return data || []; },
  });
  const links = linksQ.data || [];
  const kinds = availableKinds({ thread, links }).filter(kind => !compactFollowup || kind === "followup");
  const refresh = () => { qc.invalidateQueries({ queryKey: ["gh-handoff-links", thread.id] }); qc.invalidateQueries({ queryKey: ["eng-thread-messages", thread.id] }); qc.invalidateQueries({ queryKey: ["eng-thread"] }); qc.invalidateQueries({ queryKey: ["ai-dev-overview"] }); qc.invalidateQueries({ queryKey: ["ai-dev-threads"] }); };

  const preview = useMutation({
    mutationFn: ({ kind, report, release }) => call({ action: "preview", thread_id: thread.id, kind, ...(release ? { release_auto: true } : {}), ...(report !== undefined && report !== null ? { report_text: report } : {}) }),
    onSuccess: (p, v) => setDlg((d) => ({ ...(d || {}), kind: v.kind, preview: p, error: "" })),
    onError: (e, v) => setDlg((d) => ({ ...(d || {}), kind: v.kind, preview: null, error: e.message })),
  });
  const send = useMutation({
    mutationFn: ({ kind, report, sha, release }) => call({ action: "send", thread_id: thread.id, kind, approval_sha256: sha, ...(release ? { release_auto: true } : {}), ...(report ? { report_text: report } : {}) }),
    onSuccess: (r) => { setDlg(null); setMsg(r.already_sent ? `Already sent as issue #${r.issue_number}.` : `Sent to GitHub as issue #${r.issue_number}.`); refresh(); },
    onError: (e) => setDlg((d) => ({ ...(d || {}), error: e.message, findings: e.detail?.findings })),
  });
  const sync = useMutation({
    mutationFn: () => call({ action: "refresh", thread_id: thread.id }),
    onSuccess: (r) => { setMsg(`Checked GitHub (read-only): ${r.synced} fact(s) replayed (labels, comments, pull requests, checks).`); refresh(); },
    onError: (e) => setMsg(e.message),
  });
  const abandon = useMutation({
    mutationFn: async (id) => { const { error } = await supabase.rpc("ai_developer_github_abandon", { p_link_id: id }); if (error) throw error; },
    onSuccess: refresh, onError: (e) => setMsg(e.message),
  });

  if (cfgQ.isLoading) return null;
  const enabled = !!cfgQ.data?.enabled;

  return (
    <div className={compactFollowup ? "space-y-2" : "rounded-md border border-slate-200 bg-white p-3 space-y-2"}>
      {!compactFollowup && <div className="flex items-center gap-2 flex-wrap">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Github className="w-4 h-4" />Claude Code via GitHub</span>
        {!enabled && <Badge variant="outline" className="text-xs bg-slate-100 text-slate-700 border-slate-200">Switched off - enable it in AI Developer settings</Badge>}
        {links.length > 0 && <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" onClick={() => sync.mutate()} disabled={sync.isPending}>{sync.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <RefreshCw className="w-3 h-3 mr-1" />}Refresh from GitHub</Button>}
      </div>}
      {!compactFollowup && links.map((l) => {
        const d = describeLink(l);
        return (
          <div key={l.id} className="rounded border border-slate-200 bg-slate-50 p-2 text-sm space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium text-slate-900">#{l.seq} {l.kind === "implement" ? "Implementation" : l.kind === "followup" ? "Follow-up" : "Investigation"}</span>
              <Badge variant="outline" className="text-xs">{d.headline}</Badge>
              {l.issue_url && <a href={l.issue_url} target="_blank" rel="noopener noreferrer" className="text-xs text-indigo-700 hover:underline inline-flex items-center gap-0.5">Issue #{l.issue_number}<ExternalLink className="w-3 h-3" /></a>}
              {l.pr_url && <a href={l.pr_url} target="_blank" rel="noopener noreferrer" className="text-xs text-indigo-700 hover:underline inline-flex items-center gap-0.5">{l.pr_draft ? "Draft PR" : "PR"} #{l.pr_number}<ExternalLink className="w-3 h-3" /></a>}
              {["reserved", "sent", "accepted", "investigating", "in_progress"].includes(l.status) && <button className="text-[11px] text-slate-500 underline ml-auto" onClick={() => { if (window.confirm("Mark this assignment as abandoned? It does not cancel anything on GitHub.")) abandon.mutate(l.id); }}>mark abandoned</button>}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {d.chips.map((c, i) => <Badge key={i} variant="outline" className={`text-[11px] ${TONE[c.tone] || TONE.slate}`} title={c.source}>{c.text}</Badge>)}
            </div>
            <p className="text-[11px] text-slate-500">{d.source}{l.last_event_at ? ` - last update ${formatTimestamp(l.last_event_at)}` : ""}{l.failure ? ` - ${l.failure}` : ""}</p>
          </div>
        );
      })}
      {enabled && kinds.map((k) => (
        <div key={k} className="flex items-center gap-2 flex-wrap">
          <Button size="sm" variant={k === "initial" ? "default" : "outline"} onClick={() => { setMsg(""); setDlg({ kind: k, report: null, preview: null, error: "" }); preview.mutate({ kind: k, report: null }); }}>{compactFollowup ? "Review and send answer" : KIND_TEXT[k].label}</Button>
          {!compactFollowup && <span className="text-[11px] text-slate-500">{KIND_TEXT[k].help}</span>}
        </div>
      ))}
      {!compactFollowup && enabled && thread.protected_review && <p className="text-[11px] text-rose-800 flex items-center gap-1"><ShieldAlert className="w-3 h-3" />Protected module: Claude Code investigates and proposes a plan (and a patch as plain text). It does not change this code; a person applies it.</p>}
      {msg && <p className="text-xs text-slate-700">{msg}</p>}

      <Dialog open={!!dlg} onOpenChange={(o) => { if (!o && !send.isPending) setDlg(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review the GitHub assignment</DialogTitle>
            <DialogDescription>This exact text will become a private GitHub issue that your Claude Code scheduled task reads. It must contain no resident, medical, financial-account or credential information. You can edit the report below.</DialogDescription>
          </DialogHeader>
          {preview.isPending && <p className="text-sm text-slate-600 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Preparing the preview…</p>}
          {dlg?.error && <p className="text-sm text-rose-700">{dlg.error}</p>}
          {dlg?.preview && (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">Title: <span className="font-medium">{dlg.preview.title}</span></p>
              {dlg.preview.mode === "autonomous" ? (
                <p className="rounded border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900"><b>Autonomous run.</b> Your approval of this text is the only approval: Claude Code investigates, implements, runs the tests, repairs failures and opens a <b>draft</b> pull request, and the results appear here automatically. You are asked only if essential information is missing or it is genuinely blocked. Nothing is merged or deployed.</p>
              ) : dlg.preview.protected_review ? (
                <p className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-900"><b>Protected area: plan only.</b> Claude Code investigates and proposes a plan; it never changes this code.</p>
              ) : null}
              {dlg.preview.mode === "autonomous" && !dlg.preview.protected_review && (
                <label className="flex items-start gap-2 rounded border border-slate-200 p-2 text-xs text-slate-800">
                  <input type="checkbox" className="mt-0.5" checked={!!dlg.release} disabled={preview.isPending}
                    onChange={(e) => { const release = e.target.checked; setDlg((d) => ({ ...d, release })); preview.mutate({ kind: dlg.kind, report: dlg.report, release }); }} />
                  <span><b>Allow automatic release if eligible.</b> Only a test-only or owner-allow-listed small fix may merge without you, after an independent gate re-checks the exact commit, and only while the release switch in settings is on. Everything else stays for your review. Changing this re-creates the preview.</span>
                </label>
              )}
              <label className="text-xs font-medium text-slate-700">Report text (edit to remove anything sensitive, then preview again)</label>
              <Textarea rows={5} className="text-sm" value={dlg.report ?? (dlg.preview.body.match(/\n\*\*[^\n]*\*\*\n\n([\s\S]*?)(?:\n\n## |\n\n<!--)/)?.[1] ?? "")}
                onChange={(e) => setDlg((d) => ({ ...d, report: e.target.value }))} />
              <Button size="sm" variant="outline" onClick={() => preview.mutate({ kind: dlg.kind, report: dlg.report, release: dlg.release })} disabled={preview.isPending}>Preview again</Button>
              {(dlg.preview.findings?.length > 0 || dlg.findings?.length > 0) && (
                <div className="rounded border border-rose-300 bg-rose-50 p-2 text-sm text-rose-900">
                  <p className="font-semibold">Cannot send: sensitive content detected (counts only)</p>
                  <ul className="list-disc pl-5">{(dlg.findings || dlg.preview.findings).map((f) => <li key={f.kind}>{f.kind.replace(/_/g, " ")}: {f.count}</li>)}</ul>
                </div>
              )}
              <pre className="max-h-72 overflow-auto rounded border border-slate-200 bg-slate-50 p-2 text-[11px] whitespace-pre-wrap">{dlg.preview.body}</pre>
              <p className="text-[11px] text-slate-500">Approval is bound to this text (SHA-256 {dlg.preview.approval_sha256.slice(0, 12)}…). If anything changes, you must review it again. Sending creates one issue; nothing is merged or deployed.</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDlg(null)} disabled={send.isPending}>Cancel</Button>
                <Button size="sm" disabled={!dlg.preview.sendable || send.isPending} onClick={() => send.mutate({ kind: dlg.kind, report: dlg.report, sha: dlg.preview.approval_sha256, release: dlg.release })}>
                  {send.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Sending…</> : "I reviewed this - send to GitHub"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
