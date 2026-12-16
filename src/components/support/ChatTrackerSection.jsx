/**
 * ChatTrackerSection — the Chat Tracker tab of /ai-developer.
 *
 * Every chat in the Claude "Chat Tracker" artifact that has been imported into
 * the CRM, with one action each: let the AI developer work it, or take it back.
 *
 * TWO SOURCES OF TRUTH, ON PURPOSE, AND THE SECTION SAYS WHICH IS WHICH. The
 * CRM decides who holds a chat (`engagement`). The artifact only DISPLAYS a
 * stamp, and the CRM cannot write to it -- only a Claude session can reach the
 * artifact's database -- so `stamp_state` is "what the tracker currently shows"
 * and a visible count tells you when the two have drifted. Hiding that would
 * make a stale stamp look like a working one.
 *
 * Everything here is read-only except three RPCs, each of which dry-runs first
 * (src/lib/chatTrackerApi.js). The tables are RLS-on with no client policy.
 */
import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, RefreshCw, Bot, Hand } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CHAT_STATUS_TEXT, ENGAGEMENT_TEXT, ENGAGEMENT_TONE,
  rowAction, safeChatUrl, sortRows, stampText,
} from "@/lib/chatTracker";
import {
  CHAT_TRACKER_QUERY_KEY, disengageChat, engageChat,
  fetchChatTrackerOverview, reengageChat,
} from "@/lib/chatTrackerApi";

const TONE = {
  teal: "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/40 dark:text-teal-200 dark:border-teal-900",
  amber: "bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-900",
  slate: "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900/40 dark:text-slate-300 dark:border-slate-800",
};

export default function ChatTrackerSection() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [reasonFor, setReasonFor] = useState(null);
  const [reason, setReason] = useState("");

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: CHAT_TRACKER_QUERY_KEY,
    queryFn: fetchChatTrackerOverview,
    staleTime: 30 * 1000,
  });

  const rows = useMemo(() => sortRows(data?.chats || []), [data]);
  const counts = data?.counts || {};
  const staleStamps = Number(data?.stamp_out_of_date || 0);

  const done = (label) => (res) => {
    const body = res?.result || {};
    const refused = body.engaged === false || body.disengaged === false || body.reengaged === false;
    setMsg(refused ? (body.reason || "Refused.") : label);
    setReasonFor(null);
    setReason("");
    qc.invalidateQueries({ queryKey: CHAT_TRACKER_QUERY_KEY });
  };
  const failed = (e) => setMsg(e?.message || "Something went wrong.");

  const engage = useMutation({ mutationFn: engageChat, onSuccess: done("The AI developer has picked it up."), onError: failed });
  const disengage = useMutation({
    mutationFn: ({ id, why }) => disengageChat(id, why),
    onSuccess: done("Taken back. The AI developer has stopped on that chat."),
    onError: failed,
  });
  const reengage = useMutation({ mutationFn: reengageChat, onSuccess: done("Handed back to the AI developer."), onError: failed });
  const busy = engage.isPending || disengage.isPending || reengage.isPending;

  if (isLoading) {
    return (
      <div className="rounded-md border bg-white dark:bg-card p-4 text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading the Chat Tracker…
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-md border bg-white dark:bg-card p-4 text-sm text-destructive">
        Could not load the Chat Tracker: {error.message}
      </div>
    );
  }

  return (
    <div className="rounded-md border bg-white dark:bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Bot className="w-4 h-4" /> Chat Tracker
          </h2>
          <p className="mt-1 text-xs text-muted-foreground max-w-2xl">
            Chats from the Claude Chat Tracker. The AI developer works what it holds through the same
            route as a help ticket — same protected-code policy, same release gate, same merge by you.
            A chat&apos;s notes are context, never approval.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCw className={`w-3 h-3 mr-1 ${isFetching ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {["engaged", "available", "paused_by_owner", "closed"].map((k) =>
          counts[k] ? (
            <Badge key={k} variant="outline" className={TONE[ENGAGEMENT_TONE[k]]}>
              {ENGAGEMENT_TEXT[k]}: {counts[k]}
            </Badge>
          ) : null,
        )}
        {staleStamps > 0 && (
          <Badge variant="outline" className={TONE.amber} title="The CRM cannot write to the Claude artifact; a Claude session pushes the stamp.">
            {staleStamps} stamp{staleStamps === 1 ? "" : "s"} not yet shown in the tracker
          </Badge>
        )}
      </div>

      {msg && <p className="text-xs rounded bg-muted/40 px-2 py-1.5">{msg}</p>}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No chats imported yet. Ask Claude to import the Chat Tracker.
        </p>
      ) : (
        <ul className="divide-y">
          {rows.map((r) => {
            const act = rowAction(r);
            const url = safeChatUrl(r.url);
            return (
              <li key={r.source_id} className="py-2.5 space-y-1.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium break-words">{r.title}</p>
                    <p className="text-[11px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>{r.area}</span>
                      <span>{CHAT_STATUS_TEXT[r.chat_status] || r.chat_status}</span>
                      {r.last_active && <span>Last active {r.last_active}</span>}
                      <span>{stampText(r)}</span>
                    </p>
                  </div>
                  <Badge variant="outline" className={`${TONE[ENGAGEMENT_TONE[r.engagement]]} text-[11px] shrink-0`}>
                    {ENGAGEMENT_TEXT[r.engagement] || r.engagement}
                  </Badge>
                </div>

                {r.engagement === "paused_by_owner" && r.disengage_reason && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-200">
                    You took it back: {r.disengage_reason}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  {url && (
                    <a href={url} target="_blank" rel="noopener noreferrer"
                       className="text-[11px] text-indigo-700 dark:text-indigo-300 hover:underline inline-flex items-center gap-0.5">
                      Open chat <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {r.issue_url && (
                    <a href={r.issue_url} target="_blank" rel="noopener noreferrer"
                       className="text-[11px] text-indigo-700 dark:text-indigo-300 hover:underline inline-flex items-center gap-0.5">
                      Issue #{r.issue_number} <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {r.pr_url && (
                    <a href={r.pr_url} target="_blank" rel="noopener noreferrer"
                       className="text-[11px] text-indigo-700 dark:text-indigo-300 hover:underline inline-flex items-center gap-0.5">
                      {r.pr_merged ? "PR" : "Draft PR"} #{r.pr_number} <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {r.thread_status && (
                    <span className="text-[11px] text-muted-foreground">Thread: {r.thread_status}</span>
                  )}

                  <span className="ml-auto flex items-center gap-1.5">
                    {act.why && <span className="text-[11px] text-muted-foreground">{act.why}</span>}
                    {act.action === "engage" && (
                      <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy}
                              onClick={() => engage.mutate(r.source_id)}>
                        <Bot className="w-3 h-3 mr-1" /> {act.label}
                      </Button>
                    )}
                    {act.action === "reengage" && (
                      <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy}
                              onClick={() => reengage.mutate(r.source_id)}>
                        <Bot className="w-3 h-3 mr-1" /> {act.label}
                      </Button>
                    )}
                    {act.action === "disengage" && reasonFor !== r.source_id && (
                      <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={busy}
                              onClick={() => { setReasonFor(r.source_id); setReason(""); }}>
                        <Hand className="w-3 h-3 mr-1" /> {act.label}
                      </Button>
                    )}
                  </span>
                </div>

                {reasonFor === r.source_id && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded bg-muted/40 p-2">
                    <Input value={reason} onChange={(e) => setReason(e.target.value)}
                           placeholder="Why are you taking it back? (optional)"
                           className="h-7 text-[11px] flex-1 min-w-[180px]"
                           onKeyDown={(e) => { if (e.key === "Enter") disengage.mutate({ id: r.source_id, why: reason }); }} />
                    <Button size="sm" className="h-7 text-[11px]" disabled={busy}
                            onClick={() => disengage.mutate({ id: r.source_id, why: reason })}>
                      Take it back
                    </Button>
                    <Button size="sm" variant="ghost" className="h-7 text-[11px]"
                            onClick={() => { setReasonFor(null); setReason(""); }}>
                      Cancel
                    </Button>
                    <p className="text-[11px] text-muted-foreground basis-full">
                      Nothing the AI developer already produced is discarded, and it will not pick this
                      chat up again until you hand it back.
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
