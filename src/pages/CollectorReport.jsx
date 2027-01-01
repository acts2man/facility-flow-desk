import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams, Link } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Printer } from "lucide-react";
import {
  money, pct, addDays, weekRange, CLOSED_REASON_LABELS, OUTCOME_LABELS, METHOD_LABELS,
} from "@/lib/collectorReport";

import { usePersonLabel } from "@/hooks/usePersonLabel";
/**
 * Collector Report: one click, one database call (get_collector_report).
 * Every figure is computed in Postgres; this page only lays it out and prints.
 * MasterCare is shown on its own and never credited to the collector.
 */

function presets(today) {
  const wk = weekRange(today);
  const lastWk = weekRange(addDays(wk.start, -3));
  return [
    { key: "this_week", label: "This week", start: wk.start, end: today },
    { key: "last_week", label: "Last week", start: lastWk.start, end: lastWk.end },
    { key: "30", label: "Last 30 days", start: addDays(today, -29), end: today },
    { key: "90", label: "Last 90 days", start: addDays(today, -89), end: today },
  ];
}

function fmtDay(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
  });
}

function Tile({ label, value, sub }) {
  return (
    <div className="rounded-md border p-3 break-inside-avoid">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

export default function CollectorReport() {
  const who = usePersonLabel();
  const today = todayLA();
  const [params, setParams] = useSearchParams();
  const list = presets(today);
  const start = params.get("start") || list[2].start;
  const end = params.get("end") || today;

  const q = useQuery({
    queryKey: ["collector-report", start, end],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_collector_report", { p_start: start, p_end: end });
      if (error) throw error;
      return data;
    },
  });

  const r = q.data;
  const t = r?.totals || {};
  const res = r?.results || {};
  const mc = r?.mastercare || {};

  const effortsByAccount = useMemo(() => {
    const m = new Map();
    for (const e of r?.efforts || []) {
      const k = e.collection_case_id;
      if (!m.has(k)) m.set(k, { name: e.resident_name || "Unknown", payer: e.payer_name, balance: e.balance_due, rows: [] });
      m.get(k).rows.push(e);
    }
    return Array.from(m.values());
  }, [r]);

  const setRange = (s, e) => setParams({ start: s, end: e }, { replace: true });

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto print:p-0">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div>
          <h1 className="text-2xl font-semibold">Collector Report</h1>
          <p className="text-sm text-muted-foreground">
            Collection attempts, the queue, and results for any dates. MasterCare is shown separately and is not credited.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {list.map((p) => (
            <Button key={p.key} size="sm" variant={p.start === start && p.end === end ? "default" : "outline"}
              onClick={() => setRange(p.start, p.end)}>{p.label}</Button>
          ))}
          <Input type="date" className="h-8 w-36" value={start} max={end} onChange={(e) => e.target.value && setRange(e.target.value, end)} />
          <Input type="date" className="h-8 w-36" value={end} min={start} max={today} onChange={(e) => e.target.value && setRange(start, e.target.value)} />
          <Button size="sm" variant="outline" onClick={() => window.print()}><Printer className="w-4 h-4 mr-1.5" />Print</Button>
        </div>
      </div>

      <div className="hidden print:block">
        <h1 className="text-xl font-semibold">Collector Report</h1>
        <p className="text-sm">{fmtDay(start)} to {fmtDay(end)}</p>
      </div>

      {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {q.error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          Could not load the report: {q.error.message}
        </div>
      )}

      {r && (
        <>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Effort</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Tile label="Collection attempts" value={t.attempts} sub={`${t.calls} calls, ${t.written} emails/texts/letters`} />
              <Tile label="Accounts reached out to" value={t.accounts} sub={`${t.reached} conversations, ${t.promises} promises`} />
              <Tile label="Days with attempts" value={`${t.days_with_attempts} of ${t.workdays}`} sub="workdays in range" />
              <Tile label="Invoice resends" value={t.resends} sub="recorded, not counted as attempts" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">The queue</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <Tile label="Items due (account-days)" value={t.items_due} />
              <Tile label="Worked with an attempt" value={t.items_worked} sub={pct(t.items_worked, t.items_due) != null ? `${pct(t.items_worked, t.items_due)}%` : null} />
              <Tile label="Closed with a reason" value={t.items_skipped} />
              <Tile label="Closed with no attempt" value={t.items_closed_no_attempt} sub="before this change, Done needed nothing" />
              <Tile label="Not worked / carried" value={t.items_not_worked} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Results (not MasterCare)</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Tile label="Collected" value={money(res.collected)} sub={`${money(res.collected_past_due)} of it on past-due invoices`} />
              <Tile label="Paid within 30 days after an attempt" value={money(res.collected_after_attempt)} sub={`${res.residents_paid_after_attempt} residents`} />
              <Tile label="Past due at start" value={money(res.past_due_start)} />
              <Tile label="Past due at end" value={money(res.past_due_end)}
                sub={`${Number(res.past_due_end) <= Number(res.past_due_start) ? "down" : "up"} ${money(Math.abs(res.past_due_end - res.past_due_start))} (approximate)`} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">MasterCare (separate, not credited)</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Tile label="Weekly statements sent" value={mc.statements_sent} />
              <Tile label="Other MasterCare efforts" value={mc.other_efforts} />
              <Tile label="Collected" value={money(mc.collected)} />
              <Tile label="Past due" value={`${money(mc.past_due_start)} → ${money(mc.past_due_end)}`} />
            </CardContent>
          </Card>

          <Card className="break-inside-avoid">
            <CardHeader className="pb-2"><CardTitle className="text-base">Day by day</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground text-left">
                  <tr>
                    <th className="py-1 pr-2">Day</th><th className="pr-2 text-right">Attempts</th><th className="pr-2 text-right">Calls</th>
                    <th className="pr-2 text-right">Accounts</th><th className="pr-2 text-right">Due</th><th className="pr-2 text-right">Worked</th>
                    <th className="pr-2 text-right">Reason</th><th className="pr-2 text-right">No attempt</th><th className="pr-2 text-right">Not worked</th>
                    <th className="pr-2 text-right">Resends</th><th className="pr-2">Her note</th>
                  </tr>
                </thead>
                <tbody>
                  {(r.daily || []).map((d) => (
                    <tr key={d.d} className={`border-t ${Number(d.attempts) === 0 ? "bg-amber-50/60" : ""}`}>
                      <td className="py-1 pr-2 whitespace-nowrap">{fmtDay(d.d)}</td>
                      <td className="pr-2 text-right tabular-nums">{d.attempts}</td>
                      <td className="pr-2 text-right tabular-nums">{d.calls}</td>
                      <td className="pr-2 text-right tabular-nums">{d.accounts}</td>
                      <td className="pr-2 text-right tabular-nums">{d.due}</td>
                      <td className="pr-2 text-right tabular-nums">{d.worked}</td>
                      <td className="pr-2 text-right tabular-nums">{d.skipped}</td>
                      <td className="pr-2 text-right tabular-nums">{d.closed_no_attempt}</td>
                      <td className="pr-2 text-right tabular-nums">{d.not_worked}</td>
                      <td className="pr-2 text-right tabular-nums">{d.resends}</td>
                      <td className="pr-2 text-xs">{d.review_note || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {(r.people || []).length > 1 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">By person</CardTitle></CardHeader>
              <CardContent className="text-sm space-y-1">
                {r.people.map((p) => (
                  <div key={p.person} className="flex justify-between">
                    <span>{p.person}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {p.attempts} attempts · {p.calls} calls · {p.accounts} accounts · {p.promises} promises
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Every attempt and note, by account ({effortsByAccount.length} accounts)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {effortsByAccount.length === 0 && <p className="text-sm text-muted-foreground">No attempts in this range.</p>}
              {effortsByAccount.map((a, idx) => (
                <div key={idx} className="border-t pt-2 break-inside-avoid">
                  <div className="flex justify-between text-sm font-medium">
                    <span>{a.name}{a.payer ? <span className="text-muted-foreground font-normal"> · {a.payer}</span> : null}</span>
                    <span className="tabular-nums">{money(a.balance)} open</span>
                  </div>
                  <ul className="text-sm mt-1 space-y-0.5">
                    {a.rows.map((e) => (
                      <li key={e.id} className={e.is_resend ? "text-muted-foreground" : ""}>
                        <span className="whitespace-nowrap">{fmtDay(e.contact_date)}</span>
                        {" · "}{METHOD_LABELS[e.contact_method] || e.contact_method || "—"}
                        {" · "}{OUTCOME_LABELS[e.outcome] || e.outcome || "—"}
                        {e.is_resend ? " (resend, not an attempt)" : ""}
                        {e.promised_amount ? ` · promised ${money(e.promised_amount)}` : ""}
                        {e.performed_by ? ` · ${who(e.performed_by)}` : ""}
                        {e.notes ? <span className="block pl-4 text-xs text-muted-foreground">{e.notes}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </CardContent>
          </Card>

          {(r.closed_without_attempt || []).length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Queue items closed without an attempt ({r.closed_without_attempt.length})</CardTitle>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground text-left">
                    <tr><th className="py-1 pr-2">Day</th><th className="pr-2">Account</th><th className="pr-2 text-right">Amount</th><th className="pr-2">How</th><th>Note</th></tr>
                  </thead>
                  <tbody>
                    {r.closed_without_attempt.map((s, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2 whitespace-nowrap">{fmtDay(s.work_date)}</td>
                        <td className="pr-2">{s.resident_name || "Unknown"}{s.payer_name ? ` · ${s.payer_name}` : ""}</td>
                        <td className="pr-2 text-right tabular-nums">{money(s.amount)}</td>
                        <td className="pr-2">{CLOSED_REASON_LABELS[s.closed_reason || "no_attempt"]}</td>
                        <td className="text-xs">{s.closed_note || ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}

          <p className="text-xs text-muted-foreground">
            An attempt is a call, voicemail, email, text, letter or visit logged on an account. Invoice resends and the MasterCare
            weekly statement are recorded but not counted. Past due is rebuilt from invoices and dated payments; credits and
            write-offs carry no date, so it is approximate. <Link className="underline print:hidden" to="/finance-collections">Back to Collections</Link>
          </p>
        </>
      )}
    </div>
  );
}
