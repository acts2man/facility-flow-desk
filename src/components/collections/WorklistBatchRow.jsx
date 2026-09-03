import React, { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Mail, Check, Undo2, AlertTriangle, ExternalLink, Clock, Layers,
} from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import {
  REASON_PRE_DUE_EMAIL_BATCH,
  REASON_PRE_DUE_EMAIL_AUTO,
  REASON_REMITTANCE_UNMATCHED,
} from "@/lib/collectionsWorklist";

/**
 * WorklistBatchRow — a worklist row that is an ACTION, not a resident.
 *
 * A `collections_worklist_item` with BOTH `collection_case_id` and `invoice_id`
 * null covers many invoices at once. Rendering it in the resident columns would
 * claim a person who does not exist, so it gets its own full-width row.
 *
 * THREE KINDS, THREE BEHAVIOURS
 *
 * 1. `pre_due_email_batch` — the accountant fires the pre-due reminder email
 *    batch by hand. The button NEVER sends on the first press: it calls
 *    send-collections-reminders with dry_run:true, shows exactly how many
 *    invoices and how much money that would touch, and only a second, explicit
 *    press sends. The edge function defaults to dry_run:true for the same
 *    reason; this is that safety made visible.
 *
 * 2. `pre_due_email_auto` — pg_cron owns it from
 *    `collections_cadence.pre_due_auto_send_from` onward. There is no button,
 *    because a person pressing one here would double-send. It reads
 *    `collections_reminder_log` for today: once a real (non-dry-run) send is on
 *    the log, the row is closed out. The edge function closes these rows itself
 *    on a real send; this is the belt to that braces, for the case where the
 *    cron ran while nobody had the screen open.
 *
 * 3. `remittance_unmatched` — not a send at all. Links to the Remittance Review
 *    tab, which is where those lines actually get cleared.
 */
export default function WorklistBatchRow({ item, workDate, onToggleDone, onMarkDone }) {
  const { toast } = useToast();
  const done = item.isDone;

  // ── pre_due_email_batch: dry run, confirm, then send ─────────────────────
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  /**
   * A non-2xx edge response comes back as a FunctionsHttpError whose JSON body
   * ({ ok:false, error }) is only reachable through `.context`. Without reading
   * it the operator sees "Failed to send a request to the Edge Function" instead
   * of the actual reason. (Same handling as base44Client's readFunctionError.)
   */
  const callFunction = async (body) => {
    const { data, error: fnError } = await supabase.functions.invoke(
      "send-collections-reminders",
      { body }
    );
    if (fnError) {
      const ctx = fnError.context;
      try {
        if (ctx && typeof ctx.json === "function") {
          const parsed = await ctx.json();
          if (parsed?.error) throw new Error(parsed.error);
        } else if (ctx && typeof ctx === "object" && ctx.error) {
          throw new Error(ctx.error);
        }
      } catch (readErr) {
        if (readErr instanceof Error && readErr.message) throw readErr;
      }
      throw new Error(fnError.message || "send-collections-reminders failed");
    }
    if (data && data.ok === false) throw new Error(data.error || "send-collections-reminders failed");
    return data || {};
  };

  const runDryRun = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await callFunction({
        work_date: workDate,
        dry_run: true,
        trigger: "manual",
      });
      setPreview(data);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const runSend = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await callFunction({
        work_date: workDate,
        dry_run: false,
        trigger: "manual",
      });
      const sent = Number(data.sent) || 0;
      const failed = Number(data.failed) || 0;
      toast({
        title: failed > 0 ? `${sent} sent, ${failed} failed` : `${sent} reminder${sent === 1 ? "" : "s"} sent`,
        description: failed > 0 ? "Check the reminder log for what failed." : undefined,
        variant: failed > 0 ? "destructive" : undefined,
      });
      setPreview(null);
      // The edge function closes today's pre-due email rows itself; this keeps
      // the row in step immediately rather than waiting for the next refetch.
      await onMarkDone?.(item);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  // ── pre_due_email_auto: has the cron actually fired today? ───────────────
  const isAuto = item.reason === REASON_PRE_DUE_EMAIL_AUTO;
  const autoLogQuery = useQuery({
    queryKey: ["collections-reminder-log", workDate],
    queryFn: async () => {
      const { data, error: qErr } = await supabase
        .from("collections_reminder_log")
        .select("id, status, amount, invoice_id")
        .eq("work_date", workDate)
        .eq("dry_run", false);
      if (qErr) throw qErr;
      return data || [];
    },
    enabled: isAuto,
    staleTime: 60_000,
    refetchInterval: isAuto && !done ? 5 * 60_000 : false,
  });

  const autoSentCount = (autoLogQuery.data || []).filter((r) => r.status === "sent").length;
  const autoFired = (autoLogQuery.data || []).length > 0;

  // Close the informational row out once the log shows the send happened. Fired
  // once per mount per outcome — the ref stops a re-render from re-issuing the
  // update while the invalidation is still in flight.
  const autoClosed = useRef(false);
  useEffect(() => {
    if (!isAuto || done || !autoFired || autoClosed.current) return;
    autoClosed.current = true;
    onMarkDone?.(item);
  }, [isAuto, done, autoFired, item, onMarkDone]);

  const money = (n) =>
    `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className={`border-b last:border-b-0 bg-muted/20 ${done ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-3 px-3 py-3">
        <Layers className="w-4 h-4 mt-0.5 text-muted-foreground shrink-0" />

        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className={`text-sm font-medium ${done ? "line-through" : ""}`}>
              {item.reasonDetailBase || item.reasonDetail || item.reasonLabel || "Batch action"}
            </span>
            <span className="text-sm font-semibold shrink-0">{money(item.amount)}</span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
              {item.trackLabel}
            </Badge>
            <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">
              One action, many invoices
            </Badge>
          </div>

          {/* ── a) Manual email batch ─────────────────────────────────────── */}
          {item.reason === REASON_PRE_DUE_EMAIL_BATCH && !done && (
            <div className="pt-1 space-y-2">
              {!preview ? (
                <Button size="sm" className="h-7 text-xs" onClick={runDryRun} disabled={busy}>
                  <Mail className="w-3 h-3 mr-1.5" />
                  {busy ? "Checking…" : "Send reminders"}
                </Button>
              ) : (
                <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 space-y-2">
                  <p className="font-medium">
                    {preview.candidates || 0} invoice{preview.candidates === 1 ? "" : "s"} ·{" "}
                    {money(preview.total_amount)} would be emailed.
                  </p>
                  {Array.isArray(preview.by_offset) && preview.by_offset.length > 0 && (
                    <ul className="list-disc pl-5 space-y-0.5">
                      {preview.by_offset
                        .filter((o) => o.count > 0)
                        .map((o) => (
                          <li key={o.days_before_due}>
                            {o.count} due in {o.days_before_due} day{o.days_before_due === 1 ? "" : "s"}
                          </li>
                        ))}
                    </ul>
                  )}
                  {preview.note && <p className="text-blue-800">{preview.note}</p>}
                  <div className="flex items-center gap-2 pt-0.5">
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={runSend}
                      disabled={busy || !preview.candidates}
                    >
                      {busy
                        ? "Sending…"
                        : `Send ${preview.candidates || 0} reminder${preview.candidates === 1 ? "" : "s"}`}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setPreview(null)}
                      disabled={busy}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── b) Automatic email batch — informational only ─────────────── */}
          {isAuto && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground pt-0.5">
              <Clock className="w-3 h-3" />
              Sends automatically
              {autoFired
                ? ` · ${autoSentCount} sent today`
                : autoLogQuery.isLoading
                  ? " · checking the log…"
                  : " · not fired yet today"}
            </p>
          )}

          {/* ── c) Unmatched remittance lines ────────────────────────────── */}
          {item.reason === REASON_REMITTANCE_UNMATCHED && (
            <Link
              to="/finance-collections?tab=remittance-review"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline pt-0.5"
            >
              Open Remittance Review <ExternalLink className="w-3 h-3" />
            </Link>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* An automatic row is closed out by the log, not by a person. */}
        {!isAuto && (
          <div className="pt-0.5 shrink-0">
            <Button
              size="sm"
              variant={done ? "ghost" : "outline"}
              className="h-7 text-xs"
              onClick={() => onToggleDone?.(item)}
              aria-pressed={done}
              title={done ? "Reopen this item" : "Mark this item done for today"}
            >
              {done ? (
                <><Undo2 className="w-3 h-3 mr-1.5" />Reopen</>
              ) : (
                <><Check className="w-3 h-3 mr-1.5" />Done</>
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
