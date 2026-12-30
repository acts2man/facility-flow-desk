import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import { REPOSITION_TIMES, STARTED_REASON_LABELS, repositionCardState } from "@/lib/careOrders";
import { readCareOrders, answerCareReview, answerHospiceQuestion, endCareOrder } from "@/lib/careOrdersApi";

// "Repositioning" card on a resident's MAR tab (desktop and phone). A care order, not a medication: it is never written to the
// medication table, so the medication-list compare and the MAR check do not see it. It starts by itself from the BEDRIDDEN or
// PRESSURE WOUND health flag; hospice only asks. It is never removed: ending it needs a note and keeps the history.
// Renders nothing when the resident has nothing to show, or the database is not ready / this login may not read it.
export default function RepositioningCard({ residentId, variant = "desktop" }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [ending, setEnding] = useState(false);
  const key = ["care-orders", residentId];

  const { data } = useQuery({ queryKey: key, queryFn: () => readCareOrders(residentId), enabled: !!residentId });
  const st = repositionCardState(data);

  const act = useMutation({
    mutationFn: async ({ kind, answer, id }) => {
      if (kind === "hospice") return answerHospiceQuestion(residentId, answer, note);
      if (kind === "review") return answerCareReview(id, answer, note);
      return endCareOrder(id, note);
    },
    onSuccess: (res) => {
      if (res && res.ok === false) {
        toast({ title: "Not saved", description: res.error, variant: "destructive" });
        return;
      }
      setNote("");
      setEnding(false);
      qc.invalidateQueries({ queryKey: key });
      toast({ title: "Saved" });
    },
    onError: (err) => toast({ title: "Could not save", description: err?.message, variant: "destructive" }),
  });

  if (!st.show) return null;
  const busy = act.isPending;
  const noteBox = (
    <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2}
      placeholder="Why can repositioning stop? (required to end it)" className="text-sm" />
  );

  return (
    <Card className="border-sky-300" data-variant={variant}>
      <CardHeader className="pb-2">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <RotateCw className="w-4 h-4 text-sky-700" />Repositioning
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {st.active ? (
          <div className="rounded-md bg-sky-50 border border-sky-200 p-3 space-y-2">
            <div className="font-medium">Reposition every 2 hours, day and night</div>
            <div className="text-xs text-muted-foreground">
              Started {st.active.started_at ? format(new Date(st.active.started_at), "MMM d, yyyy") : ""}
              {" - "}{STARTED_REASON_LABELS[st.active.started_reason] || st.active.started_reason}
            </div>
            <div className="flex flex-wrap gap-1">
              {REPOSITION_TIMES.map((t) => (
                <span key={t} className="rounded bg-white border border-sky-200 px-1.5 py-0.5 text-xs">{t}</span>
              ))}
            </div>
            <div className="text-xs text-muted-foreground">Record each turn on the paper MAR (12 a day).</div>
            {st.canAnswer && !st.removedQuestion && (
              ending ? (
                <div className="space-y-2">
                  {noteBox}
                  <div className="flex gap-2">
                    <Button size="sm" variant="destructive" disabled={busy}
                      onClick={() => act.mutate({ kind: "end", id: st.active.id })}>End repositioning</Button>
                    <Button size="sm" variant="outline" onClick={() => { setEnding(false); setNote(""); }}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setEnding(true)}>End repositioning...</Button>
              )
            )}
          </div>
        ) : null}

        {st.removedQuestion && (
          <div className="rounded-md bg-amber-50 border border-amber-300 p-3 space-y-2">
            <div className="font-medium">The health flag that started repositioning was removed. Does the resident still need it?</div>
            {st.canAnswer ? (
              <>
                {noteBox}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => act.mutate({ kind: "review", id: st.removedQuestion.id, answer: "yes" })}>
                    Yes, keep it
                  </Button>
                  <Button size="sm" variant="destructive" disabled={busy}
                    onClick={() => act.mutate({ kind: "review", id: st.removedQuestion.id, answer: "no" })}>
                    No, end it
                  </Button>
                </div>
              </>
            ) : <div className="text-xs text-muted-foreground">Waiting for the overseer or an administrator to answer.</div>}
          </div>
        )}

        {st.askHospice && (
          <div className="rounded-md bg-amber-50 border border-amber-300 p-3 space-y-2">
            <div className="font-medium">This resident is on hospice. Do they need to be repositioned every 2 hours?</div>
            {st.canAnswer ? (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy} onClick={() => act.mutate({ kind: "hospice", answer: "yes" })}>Yes, add it to the MAR</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => act.mutate({ kind: "hospice", answer: "no" })}>No, not needed</Button>
              </div>
            ) : <div className="text-xs text-muted-foreground">Waiting for the overseer or an administrator to answer.</div>}
          </div>
        )}

        {st.roomMismatch && (
          <div className="flex items-start gap-2 text-xs text-amber-800">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            This resident is flagged bedridden, but their room is not set as a bedridden room in Home Setup.
          </div>
        )}

        {st.ended.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Earlier repositioning ({st.ended.length})</summary>
            <ul className="mt-1 space-y-1">
              {st.ended.map((o) => (
                <li key={o.id}>
                  {o.started_at ? format(new Date(o.started_at), "MMM d, yyyy") : ""} to {o.ended_at ? format(new Date(o.ended_at), "MMM d, yyyy") : ""}
                  {o.end_note ? ` - ${o.end_note}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
