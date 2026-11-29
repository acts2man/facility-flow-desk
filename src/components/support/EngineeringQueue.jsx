// The AI Developer queue: one list for escalated Help & Support tickets and direct assignments, grouped by what needs the administrator
// (questions, plan approvals), what is new, what is running, and results (findings, tests, draft PRs). Opening a row shows the persistent
// conversation with the agent (EngineeringThreadPanel) including the GitHub handoff. Read-only except creating an assignment.
import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Bot, GitPullRequest, Loader2, ShieldAlert, MessageCircleQuestion, FileText, ArrowRight } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { SECTIONS, groupQueue, holdReason, ticketNextAction, REPORTER_REPLY_TEMPLATE, testsText, policyText, sourceText, validateAssignment } from "@/lib/aiDeveloperQueue";
import { STATUS_TEXT } from "@/lib/aiDeveloperGithub";
import EngineeringThreadPanel from "@/components/support/EngineeringThreadPanel";
import { callHandoff } from "@/lib/aiDeveloperGithubApi";
import { syncOnce, SYNC_INTERVAL_MS } from "@/lib/aiDeveloperAutoSync";

const rpc = async (fn, args) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw error; return data; };

function Row({ row, selected, onSelect, reason }) {
  const link = row.link;
  const tests = testsText(link); const policy = policyText(link);
  return (
    <div className={`rounded-md border px-3 py-2 text-xs ${selected ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
      <button type="button" onClick={() => onSelect(row.id)} className="w-full text-left" aria-label={`Open ${row.title}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-900 truncate max-w-full">{row.title}</span>
          <Badge variant="outline" className="h-4 px-1 text-[10px]">{sourceText(row)}</Badge>
          {row.protected_review && <Badge variant="outline" className="h-4 px-1 text-[10px] bg-rose-100 text-rose-900 border-rose-300"><ShieldAlert className="w-2.5 h-2.5 mr-0.5" />Protected</Badge>}
        </div>
        <p className="mt-0.5 text-slate-600">
          {link ? (STATUS_TEXT[link.status] || link.status) : "Not sent to GitHub yet"}
          {row.module_id ? ` · ${row.module_id}` : ""}
        </p>
        {reason && <p className="mt-1 text-amber-900">{reason}</p>}
        {!reason && row.open_question && <p className="mt-1 text-amber-900 flex gap-1"><MessageCircleQuestion className="w-3 h-3 mt-0.5 shrink-0" /><span className="line-clamp-2">{row.open_question}</span></p>}
        {row.latest_finding && <p className="mt-1 text-slate-700 flex gap-1"><FileText className="w-3 h-3 mt-0.5 shrink-0" /><span className="line-clamp-2">{row.latest_finding}</span></p>}
        {(tests || policy) && <p className="mt-1 text-slate-700">{[tests, policy].filter(Boolean).join(" · ")} <span className="text-slate-400">(reported by GitHub Actions)</span></p>}
      </button>
      <div className="mt-1 flex gap-3">
        {row.ticket_id && <Link to={`/support/${row.ticket_id}`} className="underline text-slate-500">Ticket →</Link>}
        {link?.issue_url && <a href={link.issue_url} target="_blank" rel="noopener noreferrer" className="underline text-slate-500">Issue #{link.issue_number}</a>}
        {(link?.pr_url || row.draft_pr_url) && <a href={link?.pr_url || row.draft_pr_url} target="_blank" rel="noopener noreferrer" className="underline text-indigo-700 inline-flex items-center gap-1"><GitPullRequest className="w-3 h-3" />{link?.pr_draft === false ? "Pull request" : "Draft PR"}</a>}
      </div>
    </div>
  );
}

function TicketNextAction({ row }) {
  const action = ticketNextAction(row);
  const [copied, setCopied] = useState(false);
  if (!action) return null;

  const copyReply = async () => {
    try {
      await navigator.clipboard.writeText(REPORTER_REPLY_TEMPLATE);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return <div className="space-y-3 rounded-lg border border-slate-200 p-4 text-sm">
    <div>
      <h3 className="font-semibold">{action.title}</h3>
      <p className="mt-1 text-muted-foreground">{action.detail}</p>
    </div>
    {row.ticket_id && <>
      <Button asChild size="sm" variant={action.readyToClose ? "default" : "outline"}>
        <Link to={`/support/${row.ticket_id}`}>Open support ticket</Link>
      </Button>
      {action.readyToClose && <div className="space-y-2">
        <p className="text-xs font-medium">Reporter reply template. Replace the bracketed text before sending.</p>
        <Textarea aria-label="Reporter reply template" value={REPORTER_REPLY_TEMPLATE} readOnly />
        <Button size="sm" variant="outline" type="button" onClick={copyReply}>{copied ? "Copied" : "Copy reply template"}</Button>
      </div>}
    </>}
  </div>;
}

export default function EngineeringQueue({ onHold = false }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState({ title: "", request: "" });
  const [error, setError] = useState("");

  const overview = useQuery({
    queryKey: ["ai-dev-overview"], refetchInterval: 15000,
    queryFn: () => rpc("ai_developer_engineering_overview", {}),
  });
  const ticketProgress = useQuery({
    queryKey: ["ai-dev-ticket-progress"], refetchInterval: 10000,
    queryFn: () => rpc("ai_developer_ticket_progress_overview", {}),
  });
  const create = useMutation({
    mutationFn: () => rpc("ai_developer_create_assignment", { p_title: form.title, p_request: form.request, p_module_id: null }),
    onSuccess: (id) => { setForm({ title: "", request: "" }); setError(""); setSelected(id); qc.invalidateQueries({ queryKey: ["ai-dev-overview"] }); },
    onError: (e) => setError(e?.message || "Could not create the assignment. Check that the direct-assignment migration is deployed."),
  });
  const submit = (e) => { e.preventDefault(); const v = validateAssignment(form); if (v) { setError(v); return; } setError(""); create.mutate(); };

  const rows = Array.isArray(overview.data) ? overview.data : [];

  // The thread follows GitHub on its own: the webhook is the primary path; this quietly reconciles live threads while the page is open (no Refresh button needed).
  const rowsRef = useRef(rows); rowsRef.current = rows;
  useEffect(() => {
    let stop = false;
    const run = async () => {
      const r = await syncOnce(rowsRef.current, (id) => callHandoff({ action: "refresh", thread_id: id }), { visible: () => typeof document === "undefined" || document.visibilityState === "visible" });
      if (!stop && r.attempted) { qc.invalidateQueries({ queryKey: ["ai-dev-overview"] }); qc.invalidateQueries({ queryKey: ["eng-thread-messages"] }); qc.invalidateQueries({ queryKey: ["eng-thread"] }); qc.invalidateQueries({ queryKey: ["gh-handoff-links"] }); }
    };
    const first = setTimeout(run, 4000); const t = setInterval(run, SYNC_INTERVAL_MS);
    return () => { stop = true; clearTimeout(first); clearInterval(t); };
  }, [qc]);
  const ticketRows = Array.isArray(ticketProgress.data) ? ticketProgress.data : [];
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const ticket of ticketRows) {
    const own = byId.get(ticket.id);
    byId.set(ticket.id, { ...own, ...ticket, assessment: { ...ticket.assessment, ...own?.assessment } });
  }
  const held = [...byId.values()].filter(row => holdReason(row) || (row.ticket_id && row.link?.release_state !== "deployed" &&
    (row.link?.pr_merged || row.link?.release_state === "merged") && ticketNextAction(row)));
  const closeout = ticketRows.filter(row => ticketNextAction(row)?.readyToClose);
  const chosen = byId.get(selected);
  const groups = groupQueue(rows.filter(row => !holdReason(byId.get(row.id))));
  if (onHold) return <Card className="border-[#dfe5ef] rounded-2xl shadow-none">
    <CardHeader><CardTitle className="text-base">On hold</CardTitle></CardHeader>
    <CardContent className="space-y-3" aria-busy={overview.isLoading || ticketProgress.isLoading}>
      {(overview.isError || ticketProgress.isError) &&
        <p role="alert" className="text-sm text-destructive">Some held work could not be loaded.</p>}
      {!overview.isLoading && !ticketProgress.isLoading && !held.length && !closeout.length && !overview.isError && !ticketProgress.isError &&
        <p className="text-sm text-muted-foreground">Nothing needs a decision right now.</p>}
      {held.map(row => <Row key={row.id} row={row} selected={selected === row.id} onSelect={setSelected} reason={holdReason(row)} />)}
      {closeout.length > 0 && <section className="space-y-2" aria-label="Ready to close">
        <h3 className="text-sm font-semibold">Ready to close</h3>
        {closeout.map(row => <Row key={row.id} row={row} selected={selected === row.id} onSelect={setSelected} reason="Deployment verified. Reply and resolve." />)}
      </section>}
      {chosen && <>
        <TicketNextAction key={`next-${chosen.id}`} row={chosen} />
        {!ticketNextAction(chosen)?.readyToClose && <EngineeringThreadPanel key={chosen.id}
          {...(rows.some(row => row.id === chosen.id) ? { threadId: chosen.id } : { ticketId: chosen.ticket_id })} />}
      </>}
    </CardContent>
  </Card>;

  return (
    <div className="space-y-4" data-testid="engineering-queue">
      <Card className="border-[#dfe5ef] rounded-2xl shadow-none">
        <CardHeader className="border-b border-[#e7ebf2]">
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-[#fff3d2] p-2"><Bot className="w-5 h-5 text-[#bd8420]" /></span>
            <div>
              <CardTitle className="text-[17px]">New engineering assignment</CardTitle>
              <p className="text-xs text-muted-foreground mt-1">Goes into the same queue as escalated support tickets. Nothing leaves the CRM until you preview and approve the GitHub assignment.</p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          <form onSubmit={submit} className="space-y-3">
            <Input aria-label="Assignment title" maxLength={200} placeholder="Short title, for example: Add a unit test for the BAA status helper" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
            <Textarea aria-label="What needs to happen" className="min-h-[110px]" maxLength={4000} placeholder="What is wrong or wanted, where you see it, what success looks like. No resident names, contact details or credentials." value={form.request} onChange={(e) => setForm((f) => ({ ...f, request: e.target.value }))} />
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end">
              <Button type="submit" className="bg-[#17294c] hover:bg-[#243c68] text-white" disabled={create.isPending}>
                {create.isPending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Creating…</> : <>Create assignment <ArrowRight className="w-4 h-4 ml-2" /></>}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {overview.error && <p role="alert" className="text-sm text-destructive">The queue is unavailable. Apply the reviewed migrations before using it.</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        {SECTIONS.map((s) => (
          <Card key={s.key} className="border-[#dfe5ef] rounded-2xl shadow-none">
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center justify-between">{s.title}<Badge variant="secondary">{groups[s.key].length}</Badge></CardTitle></CardHeader>
            <CardContent className="space-y-2 pt-0">
              {groups[s.key].length === 0 ? <p className="text-xs text-muted-foreground">{s.empty}</p> : groups[s.key].map((r) => <Row key={r.id} row={r} selected={selected === r.id} onSelect={setSelected} />)}
            </CardContent>
          </Card>
        ))}
      </div>

      {chosen && <TicketNextAction key={chosen.id} row={chosen} />}
      {selected && <EngineeringThreadPanel threadId={selected} />}
    </div>
  );
}
