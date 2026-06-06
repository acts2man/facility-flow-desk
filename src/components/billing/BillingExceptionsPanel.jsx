import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO } from "date-fns";
import { AlertTriangle, CheckCircle, Clock, RefreshCw, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

const STATUS_COLORS = {
  open: "destructive",
  resolved: "default",
  manual_override: "secondary",
};

const STATUS_LABELS = {
  open: "⚠ Open",
  resolved: "✓ Resolved",
  manual_override: "→ Override",
};

export default function BillingExceptionsPanel() {
  const queryClient = useQueryClient();
  const [expandedException, setExpandedException] = useState(null);
  const [retryLoading, setRetryLoading] = useState(false);
  const [retrySummary, setRetrySummary] = useState(null);

  // Fetch recent billing runs
  const { data: recentRuns = [] } = useQuery({
    queryKey: ["billing-runs-recent"],
    queryFn: () => base44.entities.BillingRun.filter({}, "-run_timestamp", 5),
  });

  // Fetch open exceptions
  const { data: openExceptions = [] } = useQuery({
    queryKey: ["billing-exceptions-open"],
    queryFn: () => base44.entities.BillingException.filter({ status: "open" }, "-created_date", 20),
  });

  // Fetch latest billing run for stats
  const latestRun = recentRuns[0];

  // Resolve exception mutation
  const resolveExceptionMutation = useMutation({
    mutationFn: async ({ exceptionId, notes }) => {
      await base44.entities.BillingException.update(exceptionId, {
        status: "resolved",
        resolution_notes: notes,
        resolved_at: new Date().toISOString(),
        resolved_by: (await base44.auth.me()).email,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["billing-exceptions-open"] });
      queryClient.invalidateQueries({ queryKey: ["billing-runs-recent"] });
    },
  });

  // Retry all failed mutation
  const handleRetryAll = async () => {
    if (!window.confirm('Retry billing for all failed residents?')) return;

    setRetryLoading(true);
    setRetrySummary(null);
    try {
      const res = await base44.functions.invoke('retryBillingExceptions', {});
      setRetrySummary(res.data || res);
      queryClient.invalidateQueries({ queryKey: ["billing-exceptions-open"] });
      queryClient.invalidateQueries({ queryKey: ["billing-runs-recent"] });
    } catch (err) {
      setRetrySummary({ error: err.message });
    } finally {
      setRetryLoading(false);
    }
  };

  if (!latestRun && openExceptions.length === 0) {
    return null; // Nothing to show
  }

  const isCritical = latestRun?.status === "failure" || latestRun?.status === "warning";
  const failureCount = openExceptions.length;
  const hasAnyFailures = failureCount > 0 || (latestRun?.total_residents_failed > 0);

  return (
    <Card className={`p-4 border-l-4 ${isCritical ? "border-l-destructive bg-destructive/5" : "border-l-muted bg-muted/2"}`}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className={`w-5 h-5 ${isCritical ? "text-destructive" : "text-muted-foreground"}`} />
          <h3 className="font-semibold text-sm">Billing Exceptions</h3>
          {failureCount > 0 && <Badge variant="destructive" className="text-xs">{failureCount} Open</Badge>}
        </div>
        <div className="flex items-center gap-2">
          {hasAnyFailures && (
            <Button
              variant="default"
              size="sm"
              onClick={handleRetryAll}
              disabled={retryLoading}
              className="text-xs h-8"
            >
              {retryLoading ? (
                <>
                  <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin mr-1.5" />
                  Retrying...
                </>
              ) : (
                <>
                  <RotateCcw className="w-3.5 h-3.5 mr-1" />
                  Retry All Failed
                </>
              )}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => queryClient.invalidateQueries({ queryKey: ["billing-runs-recent"] })}>
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Retry Summary */}
      {retrySummary && (
        <div className={`mb-3 p-2.5 rounded-lg text-xs border ${
          retrySummary.error
            ? 'bg-red-50 border-red-200'
            : 'bg-emerald-50 border-emerald-200'
        }`}>
          {retrySummary.error ? (
            <p className="text-red-800 font-semibold">⚠ Retry failed: {retrySummary.error}</p>
          ) : (
            <div className="space-y-1">
              <p className="text-emerald-900 font-semibold">✓ Retry completed</p>
              <div className="flex gap-4 text-emerald-800">
                <span>Retried: {retrySummary.retried}</span>
                <span className="text-emerald-700 font-semibold">Succeeded: {retrySummary.succeeded}</span>
                {retrySummary.failed > 0 && <span className="text-red-600 font-semibold">Still failed: {retrySummary.failed}</span>}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Latest Run Status */}
      {latestRun && (
        <div className={`mb-3 p-2.5 rounded-lg text-xs ${latestRun.status === "success" ? "bg-emerald-50 border border-emerald-200" : "bg-amber-50 border border-amber-200"}`}>
          <div className="flex items-center justify-between">
            <span className="font-medium">
              {latestRun.status === "success" ? "✓ Latest run successful" : "⚠ Latest run has issues"}
            </span>
            <span className="text-muted-foreground">{format(parseISO(latestRun.completion_timestamp), "MMM d, h:mm a")}</span>
          </div>
          <div className="flex gap-4 mt-1.5 text-xs text-muted-foreground">
            <span>{latestRun.total_invoices_created} invoices</span>
            <span>{latestRun.total_residents_processed} residents</span>
            {latestRun.total_residents_failed > 0 && <span className="text-destructive font-semibold">{latestRun.total_residents_failed} failed</span>}
          </div>
        </div>
      )}

      {/* Open Exceptions List */}
      {openExceptions.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase text-muted-foreground mb-2">Failed Residents</p>
          {openExceptions.map(exc => (
            <div key={exc.id} className="bg-background border rounded-lg p-2.5">
              <button
                className="w-full flex items-center justify-between"
                onClick={() => setExpandedException(expandedException === exc.id ? null : exc.id)}
              >
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-destructive flex-shrink-0" />
                  <div className="min-w-0 text-left">
                    <p className="text-xs font-medium truncate">{exc.resident_name}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{exc.error_reason}</p>
                  </div>
                </div>
                {expandedException === exc.id ? <ChevronUp className="w-4 h-4 flex-shrink-0" /> : <ChevronDown className="w-4 h-4 flex-shrink-0" />}
              </button>

              {expandedException === exc.id && (
                <div className="mt-2.5 pt-2.5 border-t space-y-2">
                  <div className="text-xs space-y-1">
                    <p><span className="font-medium">Type:</span> {exc.exception_type}</p>
                    <p><span className="font-medium">Run:</span> {exc.billing_run_id.slice(0, 8)}</p>
                    <p><span className="font-medium">Status:</span> <Badge variant={STATUS_COLORS[exc.status] || "default"} className="text-xs">{STATUS_LABELS[exc.status]}</Badge></p>
                  </div>

                  {exc.status === "open" && (
                    <div className="flex gap-2 pt-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-xs h-7"
                        onClick={() => {
                          const notes = prompt("Resolution notes:");
                          if (notes !== null) {
                            resolveExceptionMutation.mutate({ exceptionId: exc.id, notes });
                          }
                        }}
                        disabled={resolveExceptionMutation.isPending}
                      >
                        <CheckCircle className="w-3 h-3 mr-1" />
                        Resolved
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-xs h-7"
                        onClick={() => {
                          resolveExceptionMutation.mutate({
                            exceptionId: exc.id,
                            notes: "Marked for retry in next billing run",
                          });
                        }}
                        disabled={resolveExceptionMutation.isPending}
                      >
                        <RotateCcw className="w-3 h-3 mr-1" />
                        Retry
                      </Button>
                    </div>
                  )}

                  {exc.status === "resolved" && exc.resolution_notes && (
                    <div className="text-xs bg-emerald-50 border border-emerald-200 rounded p-1.5 mt-2">
                      <p className="font-medium text-emerald-900">Resolution:</p>
                      <p className="text-emerald-800">{exc.resolution_notes}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {openExceptions.length === 0 && latestRun && latestRun.status === "success" && (
        <p className="text-xs text-emerald-700">All billing runs healthy.</p>
      )}
    </Card>
  );
}