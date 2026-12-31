import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ClipboardList, History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { fetchFirstWeekCheck, saveFirstWeekCheck, reviewFirstWeekCheck } from "@/lib/placementFirstWeekApi";
import { FINDINGS, OVERALL, blankAnswers, saveBlocker, answersPayload } from "@/lib/placementFirstWeek";

const day = (v) => {
  try { return v ? format(new Date(String(v).length === 10 ? `${v}T12:00:00` : v), "MMM d, yyyy") : "—"; } catch { return "—"; }
};
const FINDING_LABEL = Object.fromEntries(FINDINGS.map((f) => [f.value, f.label]));

/**
 * First-week check: Placement's assessment beside what the home finds, item by item.
 * Shown on the resident's Assessments tab. Renders nothing for a resident who did not come through a placement
 * lead, or for a login the database does not let read it.
 */
export default function FirstWeekCheckCard({ residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["placement-first-week", residentId];
  const q = useQuery({ queryKey: key, queryFn: () => fetchFirstWeekCheck(residentId), enabled: !!residentId, retry: false });
  const data = q.data;
  const items = data?.items || [];
  const latest = data?.checks?.[0] || null;

  const [editing, setEditing] = useState(false);
  const [answers, setAnswers] = useState({});
  const [overall, setOverall] = useState("");
  const [comments, setComments] = useState("");
  const [error, setError] = useState(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => { setAnswers(blankAnswers(items)); }, [data]);

  const blocker = useMemo(() => saveBlocker(items, answers, overall, comments), [items, answers, overall, comments]);

  const saveM = useMutation({
    mutationFn: () => saveFirstWeekCheck({ residentId, items: answersPayload(items, answers), overall, comments }),
    onSuccess: (r) => {
      if (!r?.ok) { setError(r?.error || "Could not save."); return; }
      setEditing(false); setError(null); setOverall(""); setComments("");
      qc.invalidateQueries({ queryKey: key });
      toast({ title: "First-week check saved" });
    },
    onError: (e) => setError(e.message),
  });

  if (!residentId || q.isError || !data?.available) return null;

  const set = (k, patch) => setAnswers((a) => ({ ...a, [k]: { ...a[k], ...patch } }));
  const showForm = data.can_record && (editing || !latest);

  return (
    <div className="border border-border rounded-lg p-4 bg-card space-y-3" data-testid="first-week-check">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="p-2 rounded-md bg-amber-50 text-amber-700"><ClipboardList className="w-4 h-4" /></div>
        <div className="flex-1 min-w-0">
          <h4 className="text-sm font-semibold">First-week check</h4>
          <p className="text-xs text-muted-foreground">
            Moved in {day(data.move_in_date)}{data.home ? ` · ${data.home}` : ""} · check due by {day(data.due_date)} ({data.window_days} days).
            Compare the resident with what Placement wrote in the assessment.
          </p>
        </div>
        {latest && <OverallBadge overall={latest.overall} />}
      </div>

      {latest && !showForm && <CheckView check={latest} />}
      {latest && data.can_review && latest.overall === "does_not_match" && (
        <ReviewBox check={latest} onDone={() => qc.invalidateQueries({ queryKey: key })} />
      )}

      {showForm && (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 pr-2 w-40">Item</th><th className="py-1 pr-2">Placement said</th><th className="py-1">What the home finds</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((it) => {
                  const a = answers[it.key] || {};
                  return (
                    <tr key={it.key} className="align-top" data-testid="first-week-item">
                      <td className="py-2 pr-2 font-medium">{it.label}</td>
                      <td className="py-2 pr-2 text-muted-foreground">{it.placement_said || "Nothing recorded"}</td>
                      <td className="py-2 space-y-1">
                        <div className="flex flex-wrap gap-1">
                          {FINDINGS.map((f) => (
                            <Button key={f.value} type="button" size="sm" variant={a.finding === f.value ? "default" : "outline"}
                              className="h-7 text-xs" onClick={() => set(it.key, { finding: f.value })}>{f.label}</Button>
                          ))}
                        </div>
                        {a.finding === "differs" && (
                          <Textarea rows={2} placeholder="What is different?" value={a.note || ""} onChange={(e) => set(it.key, { note: e.target.value })} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="space-y-2">
            <div className="text-sm font-medium">Overall</div>
            <div className="flex flex-wrap gap-2">
              {OVERALL.map((o) => (
                <Button key={o.value} type="button" size="sm" variant={overall === o.value ? "default" : "outline"} onClick={() => setOverall(o.value)}>{o.label}</Button>
              ))}
            </div>
            <Textarea rows={2} placeholder={overall === "does_not_match" ? "What does not match? (required)" : "Comments (optional)"}
              value={comments} onChange={(e) => setComments(e.target.value)} />
          </div>
          {(error || blocker) && <div className="text-xs text-amber-800">{error || blocker}</div>}
          <div className="flex gap-2">
            <Button size="sm" disabled={!!blocker || saveM.isPending} onClick={() => saveM.mutate()} data-testid="first-week-save">Save check</Button>
            {latest && <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setError(null); }}>Cancel</Button>}
          </div>
          <p className="text-[11px] text-muted-foreground">Saving never changes the payout. A "Does not match" result is flagged for review before Placement is paid.</p>
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        {latest && data.can_record && !showForm && (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Record a new check</Button>
        )}
        {(data.checks || []).length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => setShowHistory((v) => !v)}>
            <History className="w-3.5 h-3.5 mr-1" />{showHistory ? "Hide" : "Show"} earlier checks ({data.checks.length - 1})
          </Button>
        )}
      </div>
      {showHistory && data.checks.slice(1).map((c) => (
        <div key={c.id} className="border-t pt-2"><div className="mb-1"><OverallBadge overall={c.overall} /></div><CheckView check={c} /></div>
      ))}
    </div>
  );
}

function OverallBadge({ overall }) {
  return overall === "does_not_match"
    ? <Badge className="bg-red-100 text-red-700">Does not match</Badge>
    : <Badge className="bg-emerald-100 text-emerald-700">Matches</Badge>;
}

function CheckView({ check }) {
  return (
    <div className="space-y-2 text-sm" data-testid="first-week-view">
      <div className="text-xs text-muted-foreground">
        Recorded {day(check.recorded_at)} by {check.recorded_by}{check.late ? " · after the window" : ""}
      </div>
      <table className="w-full text-sm">
        <tbody className="divide-y">
          {(check.items || []).map((it) => (
            <tr key={it.key} className="align-top">
              <td className="py-1 pr-2 font-medium w-40">{it.label}</td>
              <td className="py-1 pr-2 text-muted-foreground">{it.placement_said || "Nothing recorded"}</td>
              <td className={`py-1 ${it.finding === "differs" ? "text-red-700" : ""}`}>
                {FINDING_LABEL[it.finding] || it.finding}{it.note ? `: ${it.note}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {check.comments && <div className="text-sm"><span className="text-muted-foreground">Comments: </span>{check.comments}</div>}
      {(check.reviews || []).map((r, i) => (
        <div key={i} className="text-xs rounded bg-muted/50 p-2">
          Review: <b>{r.decision === "pay" ? "Pay" : "Do not pay"}</b> by {r.decided_by} on {day(r.decided_at)} — {r.note}
        </div>
      ))}
    </div>
  );
}

function ReviewBox({ check, onDone }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState(null);
  const m = useMutation({
    mutationFn: (decision) => reviewFirstWeekCheck({ checkId: check.id, decision, note }),
    onSuccess: (r) => { if (!r?.ok) { setError(r?.error || "Could not save."); return; } setNote(""); setError(null); onDone(); },
    onError: (e) => setError(e.message),
  });
  return (
    <div className="rounded border border-red-200 bg-red-50/50 p-3 space-y-2" data-testid="first-week-review">
      <div className="text-sm font-medium">Payout review</div>
      <p className="text-xs text-muted-foreground">Record whether Placement should be paid for this placement. This is a record only; it does not pay or stop anything.</p>
      <Textarea rows={2} placeholder="Why? (required)" value={note} onChange={(e) => setNote(e.target.value)} />
      {error && <div className="text-xs text-amber-800">{error}</div>}
      <div className="flex gap-2">
        <Button size="sm" disabled={note.trim().length < 5 || m.isPending} onClick={() => m.mutate("pay")}>Pay</Button>
        <Button size="sm" variant="destructive" disabled={note.trim().length < 5 || m.isPending} onClick={() => m.mutate("do_not_pay")}>Do not pay</Button>
      </div>
    </div>
  );
}
