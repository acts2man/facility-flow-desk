// The AI Developer's activity, grouped by Pacific day. Everything here is read-only and comes from
// ai_developer_activity_feed / _summary, which project the authoritative engineering records: nothing on this screen is
// written by the dashboard, and an entry an administrator recorded by hand says so.
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Activity, ExternalLink, Loader2, Search, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { fetchActivityFeed, fetchActivitySummary } from "@/lib/aiDeveloperActivityApi";
import {
  activityLinks, dayHeading, entryTime, isAdministratorRecorded, kindLabel, outcomeTone, summarySentence,
} from "@/lib/aiDeveloperActivity";
import { todayLA } from "@/lib/dateLA";

const TONE = {
  success: "bg-emerald-50 text-emerald-800 border-emerald-200",
  danger: "bg-rose-50 text-rose-800 border-rose-200",
  warning: "bg-amber-50 text-amber-900 border-amber-200",
  info: "bg-sky-50 text-sky-800 border-sky-200",
  neutral: "bg-slate-50 text-slate-700 border-slate-200",
};

function Entry({ item }) {
  const links = activityLinks(item);
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 border-b border-slate-100 last:border-0">
      <span className="w-14 shrink-0 text-xs tabular-nums text-slate-500">{entryTime(item.at)}</span>
      <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium ${TONE[outcomeTone(item.outcome)]}`}>
        {kindLabel(item.kind)}
      </span>
      <span className="min-w-0 flex-1 text-sm text-slate-800">
        {item.summary}
        {isAdministratorRecorded(item) && (
          <span className="ml-1.5 text-[11px] text-slate-500">(recorded by an administrator, not observed by the pipeline)</span>
        )}
      </span>
      <span className="flex flex-wrap gap-1.5">
        {links.map((l) =>
          l.internal ? (
            <Link key={l.href} to={l.href} className="text-[11px] text-sky-700 underline underline-offset-2">{l.label}</Link>
          ) : (
            <a key={l.href} href={l.href} target="_blank" rel="noreferrer"
               className="inline-flex items-center gap-0.5 text-[11px] text-sky-700 underline underline-offset-2">
              {l.label}<ExternalLink className="h-3 w-3" />
            </a>
          ))}
      </span>
    </li>
  );
}

export default function ActivityLog() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const feed = useQuery({
    queryKey: ["ai-dev-activity", query, from, to],
    queryFn: () => fetchActivityFeed({ search: query || null, from: from || null, to: to || null }),
    refetchInterval: 60_000,
  });
  const summary = useQuery({ queryKey: ["ai-dev-activity-summary"], queryFn: () => fetchActivitySummary(), refetchInterval: 60_000 });

  const days = useMemo(() => (Array.isArray(feed.data) ? feed.data : []), [feed.data]);
  const total = days.reduce((n, d) => n + Number(d.count || 0), 0);

  // A failed read is not "no activity": say which it is.
  if (feed.isError) {
    return (
      <Card className="border-[#e6e9f0] rounded-xl shadow-none">
        <CardContent className="py-4 text-sm text-rose-700">
          The activity log could not be read ({feed.error?.message || "unknown error"}). Nothing has been lost; try again.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-[#e6e9f0] rounded-xl shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Activity className="h-4 w-4" /> Engineering activity
          <span className="text-xs font-normal text-slate-500">{total} entr{total === 1 ? "y" : "ies"}</span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {summary.isLoading ? "Reading today's summary…" : `Today: ${summarySentence(summary.data)}`}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }}
        >
          <label className="flex-1 min-w-[12rem]">
            <span className="mb-1 block text-xs font-medium text-slate-600">Search</span>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="merged, deployment, follow-up, TKT-01067…" className="h-8" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-slate-600">From</span>
            <Input type="date" value={from} max={to || todayLA()} onChange={(e) => setFrom(e.target.value)} className="h-8 w-[9.5rem]" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-slate-600">To</span>
            <Input type="date" value={to} min={from || undefined} max={todayLA()} onChange={(e) => setTo(e.target.value)} className="h-8 w-[9.5rem]" />
          </label>
          <Button type="submit" size="sm" variant="outline" className="h-8">
            <Search className="mr-1 h-3.5 w-3.5" />Apply
          </Button>
          {(query || from || to) && (
            <Button type="button" size="sm" variant="ghost" className="h-8"
                    onClick={() => { setSearch(""); setQuery(""); setFrom(""); setTo(""); }}>
              Clear
            </Button>
          )}
        </form>

        {feed.isLoading ? (
          <p className="flex items-center gap-1.5 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />Reading the activity log…
          </p>
        ) : days.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">
            {query || from || to ? "No activity matches that search." : "No engineering activity has been recorded yet."}
          </p>
        ) : (
          <div className="space-y-4">
            {days.map((d) => (
              <section key={d.day}>
                <h4 className="mb-1 flex items-center gap-2 text-sm font-semibold text-slate-800">
                  {dayHeading(d.day)}
                  <span className="text-xs font-normal text-slate-500">{d.count} entr{Number(d.count) === 1 ? "y" : "ies"}</span>
                </h4>
                <ul>{(d.items || []).map((it) => <Entry key={it.id} item={it} />)}</ul>
              </section>
            ))}
          </div>
        )}

        <p className="flex items-start gap-1.5 pt-1 text-[11px] text-slate-500">
          <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
          Entries are derived from the assignment, the agent's own comments, the assessment and the release gate's phases,
          and cannot be edited or deleted. A deployment is only shown as verified when the gate itself recorded it.
        </p>
      </CardContent>
    </Card>
  );
}
