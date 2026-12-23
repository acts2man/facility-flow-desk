import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { todayLA } from "@/lib/dateLA";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { FileText } from "lucide-react";
import { recordOnlyState, defaultReviewDate } from "@/lib/collectionsRecordOnly";

/**
 * Bill for the record only (2026-12-16). Billing keeps running and invoices
 * keep going out; the case stays off the daily queue until the review date.
 * Every change goes through collection_case_record_only(), which checks the
 * seat, the reason and the date, and writes one line to the case history.
 */
export default function RecordOnlyCard({ collectionCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();
  const state = recordOnlyState(collectionCase, today);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [reviewOn, setReviewOn] = useState(defaultReviewDate(today));

  const mutation = useMutation({
    mutationFn: async (action) => {
      const { data, error } = await supabase.rpc("collection_case_record_only", {
        p_case_id: collectionCase.id,
        p_action: action,
        p_reason: reason || null,
        p_review_on: action === "end" ? null : reviewOn || null,
        p_dry_run: false,
      });
      if (error) throw new Error(error.message);
      if (!data?.ok) throw new Error(data?.error || "Could not save.");
      return data;
    },
    onSuccess: (data) => {
      toast({ title: data.action === "end" ? "Back on the normal collections ladder" : "Billing for the record only" });
      setEditing(false);
      setReason("");
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["case-efforts", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
    },
    onError: (err) => toast({ title: "Not saved", description: err.message, variant: "destructive" }),
  });

  if (collectionCase.status === "closed" && !state.active) return null;

  return (
    <Card className={state.active ? "border-slate-300 bg-slate-50" : ""}>
      <CardContent className="p-3 space-y-2 text-sm">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-slate-600" />
            <span className="font-medium">Bill for the record only</span>
            {state.active && (
              <Badge variant="outline" className={state.reviewDue ? "bg-amber-50 text-amber-800 border-amber-300" : "bg-slate-100 text-slate-700"}>
                {state.reviewDue ? `Review due (${state.reviewOn})` : `Next review ${state.reviewOn}`}
              </Badge>
            )}
          </div>
          {!editing && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { setReviewOn(defaultReviewDate(today)); setEditing(true); }}>
                {state.active ? "Renew" : "Start"}
              </Button>
              {state.active && (
                <Button size="sm" variant="outline" disabled={mutation.isPending}
                  onClick={() => { if (window.confirm("End record-only billing? The case goes back on the normal collections ladder.")) mutation.mutate("end"); }}>
                  End
                </Button>
              )}
            </div>
          )}
        </div>
        {state.active ? (
          <p className="text-muted-foreground">
            Since {state.since}. Invoices still go out every month; this account stays off the daily queue until the review.
            {state.reason ? ` Why: ${state.reason}` : ""}
          </p>
        ) : (
          <p className="text-muted-foreground">
            For an account that will not pay where Leadership knows why. Billing continues for the record; the account
            leaves the daily queue and comes back for a review every quarter.
          </p>
        )}
        {editing && (
          <div className="space-y-2">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this account billed for the record only? (required)" rows={2} />
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-muted-foreground">Next review</span>
              <Input type="date" className="w-40 h-8" value={reviewOn} onChange={(e) => setReviewOn(e.target.value)} />
              <Button size="sm" disabled={!reason.trim() || mutation.isPending} onClick={() => mutation.mutate(state.active ? "renew" : "start")}>
                {mutation.isPending ? "Saving..." : "Save"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
