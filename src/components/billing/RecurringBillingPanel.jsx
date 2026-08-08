/**
 * RecurringBillingPanel
 * UI control to manually trigger recurring billing (mounted on /invoice-automation).
 *
 * IMPORTANT — this control is ALWAYS LIVE.
 * The routed backend is the Postgres RPC:
 *   run_recurring_billing(p_run_date date DEFAULT NULL,
 *                         p_budget_seconds integer DEFAULT 240) RETURNS jsonb
 * There is NO p_dry_run parameter and NO scope-filter parameter. The function
 * always writes. Any "preview"/"dry run"/"ignore billing date" control rendered
 * here would be a lie — the flags are dropped by the base44Client route while
 * the run commits. Hence: a confirmation dialog instead of checkboxes.
 *
 * Confirmed jsonb response keys (top level, no nesting):
 *   run_date, candidates, processed, invoices_created, skipped_no_new_invoice,
 *   errors, partial_completion, remaining_unprocessed, elapsed_seconds,
 *   results  -- array of { profile_id, result } or { profile_id, error }
 */
import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import { Play, AlertCircle, AlertTriangle, CheckCircle2 } from "lucide-react";

export default function RecurringBillingPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [result, setResult] = useState(null);

  const mutation = useMutation({
    mutationFn: async () => {
      // No dry_run / ignore_billing_date args — the RPC accepts none of them.
      // Sending them would only be dropped silently.
      const res = await base44.functions.invoke("manualRecurringBillingRun", {});
      return res.data;
    },
    onSuccess: (data) => {
      // Defensive: this runs AFTER the billing run has already committed. A
      // shape mismatch must never throw here, or the user gets no feedback and
      // re-runs the (live) job — double-billing. Everything below is optional-
      // chained with numeric fallbacks.
      setResult(data ?? null);
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles"] });
      qc.invalidateQueries({ queryKey: ["invoice-runs"] });

      const created = data?.invoices_created;
      if (created === undefined || created === null) {
        toast({
          title: "Run completed — response could not be read",
          description:
            "The billing run executed and may have created invoices, but the response was not in the expected format. Check the invoice list before running again.",
          variant: "destructive",
        });
        return;
      }

      const errorCount = Number(data?.errors ?? 0);
      toast({
        title: "Recurring billing run completed",
        description: `${created} invoice(s) created · ${Number(
          data?.processed ?? 0
        )} profile(s) processed${errorCount > 0 ? ` · ${errorCount} error(s)` : ""}`,
        variant: errorCount > 0 ? "destructive" : undefined,
      });
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err?.message || "Recurring billing run failed",
        variant: "destructive",
      });
    },
  });

  const results = Array.isArray(result?.results) ? result.results : [];
  const errorEntries = results.filter((r) => r && r.error !== undefined && r.error !== null);
  const okEntries = results.filter((r) => r && (r.error === undefined || r.error === null));

  const num = (v) => (v === undefined || v === null ? "—" : String(v));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Play className="w-4 h-4 text-primary" />
            Run Recurring Billing
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="text-sm bg-amber-50 border border-amber-200 rounded p-3 space-y-1">
            <p className="font-semibold text-amber-900 flex items-center gap-1">
              <AlertTriangle className="w-4 h-4" />
              This runs live
            </p>
            <p className="text-amber-800">
              Running this immediately creates real invoices for every billing profile whose
              next invoice date is today or earlier. There is no preview mode.
            </p>
          </div>

          <Button
            onClick={() => setConfirmOpen(true)}
            disabled={mutation.isPending}
            className="w-full gap-2"
            size="lg"
          >
            <Play className="w-4 h-4" />
            {mutation.isPending ? "Running..." : "Run Recurring Billing Now"}
          </Button>
        </CardContent>
      </Card>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Run recurring billing now?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  This immediately generates <strong>real invoices</strong> for every billing
                  profile whose next invoice date is today or earlier.
                </p>
                <p>
                  <strong>It cannot be previewed.</strong> There is no dry-run mode — the
                  backend has no non-writing code path.
                </p>
                <p>
                  <strong>It cannot be undone</strong> except by voiding the resulting invoices
                  individually.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false);
                mutation.mutate();
              }}
              disabled={mutation.isPending}
            >
              Yes, generate invoices now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Results */}
      {result && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Results</CardTitle>
              <span className="text-xs text-muted-foreground">
                Run date: {num(result.run_date)}
                {result.elapsed_seconds !== undefined && result.elapsed_seconds !== null
                  ? ` · ${result.elapsed_seconds}s`
                  : ""}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Partial completion warning */}
            {result.partial_completion === true && (
              <div className="text-sm bg-amber-50 border border-amber-300 rounded-lg p-3">
                <p className="font-semibold text-amber-900 flex items-center gap-1 mb-1">
                  <AlertTriangle className="w-4 h-4" />
                  Partial run — time budget reached
                </p>
                <p className="text-amber-800">
                  {num(result.remaining_unprocessed)} billing profile(s) were not processed.
                  Those profiles kept their existing next invoice date and will be picked up on
                  the next run.
                </p>
              </div>
            )}

            {/* Summary stats — real RPC keys */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
              <div className="border rounded-lg p-3 bg-blue-50">
                <p className="text-xs text-muted-foreground">Candidates</p>
                <p className="text-2xl font-bold text-blue-700">{num(result.candidates)}</p>
              </div>
              <div className="border rounded-lg p-3 bg-blue-50">
                <p className="text-xs text-muted-foreground">Processed</p>
                <p className="text-2xl font-bold text-blue-700">{num(result.processed)}</p>
              </div>
              <div className="border rounded-lg p-3 bg-emerald-50">
                <p className="text-xs text-muted-foreground">Invoices Created</p>
                <p className="text-2xl font-bold text-emerald-700">
                  {num(result.invoices_created)}
                </p>
              </div>
              <div className="border rounded-lg p-3 bg-gray-50">
                <p className="text-xs text-muted-foreground">Skipped (no new invoice)</p>
                <p className="text-2xl font-bold text-gray-700">
                  {num(result.skipped_no_new_invoice)}
                </p>
              </div>
              <div
                className={`border rounded-lg p-3 ${
                  Number(result.errors ?? 0) > 0 ? "bg-red-50" : "bg-emerald-50"
                }`}
              >
                <p className="text-xs text-muted-foreground">Errors</p>
                <p
                  className={`text-2xl font-bold ${
                    Number(result.errors ?? 0) > 0 ? "text-red-700" : "text-emerald-700"
                  }`}
                >
                  {num(result.errors)}
                </p>
              </div>
            </div>

            {/* Per-profile errors */}
            {errorEntries.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1">
                  <AlertCircle className="w-4 h-4 text-red-600" />
                  Profile Errors ({errorEntries.length})
                </p>
                <div className="space-y-2 bg-red-50 border border-red-200 rounded-lg p-3 max-h-64 overflow-y-auto">
                  {errorEntries.map((entry, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-red-100">
                      <p className="font-mono font-medium text-red-700">
                        {entry.profile_id ?? "(no profile_id)"}
                      </p>
                      <p className="text-red-600 break-words">
                        {typeof entry.error === "string"
                          ? entry.error
                          : JSON.stringify(entry.error)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Per-profile results */}
            {okEntries.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  Profile Results ({okEntries.length})
                </p>
                <div className="space-y-2 bg-gray-50 border border-gray-200 rounded-lg p-3 max-h-64 overflow-y-auto">
                  {okEntries.map((entry, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-gray-100">
                      <p className="font-mono font-medium">
                        {entry.profile_id ?? "(no profile_id)"}
                      </p>
                      <pre className="text-gray-700 whitespace-pre-wrap break-words mt-1">
                        {typeof entry.result === "string"
                          ? entry.result
                          : JSON.stringify(entry.result, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No per-profile detail was returned for this run.
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
