/**
 * RecurringBillingPanel
 * Manual trigger for the manualRecurringBillingRun backend function.
 * Supports Dry Run, Run Now (ignore billing date), and shows full results.
 */
import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { Play, CheckCircle2, Clock, AlertCircle, Info } from "lucide-react";
import { formatCurrency } from "@/lib/financeUtils";

export default function RecurringBillingPanel() {
  const { toast } = useToast();
  const [ignoreBillingDate, setIgnoreBillingDate] = useState(false);
  const [dryRun, setDryRun] = useState(true); // default to safe dry run
  const [result, setResult] = useState(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await base44.functions.invoke("manualRecurringBillingRun", {
        ignore_billing_date: ignoreBillingDate,
        dry_run: dryRun,
      });
      return res.data;
    },
    onSuccess: (data) => {
      setResult(data);
      toast({
        title: dryRun ? "Dry run complete" : "Recurring billing triggered",
        description: `${data.summary.generated} invoice(s) ${dryRun ? "would be" : "were"} generated · ${data.summary.skipped} skipped · ${data.summary.errors} errors`,
      });
    },
    onError: (err) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  return (
    <div className="space-y-4">
      {/* Config card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Play className="w-4 h-4 text-primary" />
            Run Recurring Billing
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-3">
            {/* Dry Run toggle */}
            <div className="flex items-start gap-3 p-3 rounded-lg border bg-amber-50 border-amber-200">
              <Checkbox
                id="dry-run"
                checked={dryRun}
                onCheckedChange={setDryRun}
                className="mt-0.5"
              />
              <div className="flex-1">
                <label htmlFor="dry-run" className="text-sm font-semibold cursor-pointer text-amber-900">
                  Dry Run (no invoices created)
                </label>
                <p className="text-xs text-amber-700 mt-0.5">
                  Preview what would be generated without saving anything. Safe for testing.
                </p>
              </div>
              {dryRun && <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-xs">Active</Badge>}
            </div>

            {/* Ignore billing date toggle */}
            <div className="flex items-start gap-3 p-3 rounded-lg border bg-muted/40">
              <Checkbox
                id="ignore-date"
                checked={ignoreBillingDate}
                onCheckedChange={setIgnoreBillingDate}
                className="mt-0.5"
              />
              <div className="flex-1">
                <label htmlFor="ignore-date" className="text-sm font-semibold cursor-pointer">
                  Run Now (override billing date)
                </label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Generates invoices for all eligible profiles regardless of their scheduled next_invoice_date.
                </p>
              </div>
              {ignoreBillingDate && <Badge className="bg-blue-100 text-blue-800 border-blue-300 text-xs">Active</Badge>}
            </div>
          </div>

          <div className="flex items-center gap-2 p-2.5 rounded-md bg-muted/30 border text-xs text-muted-foreground">
            <Info className="w-3.5 h-3.5 shrink-0" />
            {dryRun
              ? "Dry run is ON — no invoices will be saved to the database."
              : "Live run — invoices will be created and billing profiles updated."}
          </div>

          <Button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
            className="w-full gap-2"
            variant={dryRun ? "outline" : "default"}
            size="lg"
          >
            <Play className="w-4 h-4" />
            {mutation.isPending
              ? "Running..."
              : dryRun
              ? "Preview Recurring Billing (Dry Run)"
              : "Run Recurring Billing Now"}
          </Button>
        </CardContent>
      </Card>

      {/* Results */}
      {result && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Results</CardTitle>
              <div className="flex gap-2 text-xs text-muted-foreground">
                <span>{result.run_date}</span>
                {result.dry_run && <Badge className="bg-amber-100 text-amber-800 text-xs">Dry Run</Badge>}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Summary stats */}
            <div className="grid grid-cols-4 gap-3">
              <div className="border rounded-lg p-3 text-center bg-blue-50">
                <p className="text-xs text-muted-foreground">Evaluated</p>
                <p className="text-2xl font-bold text-blue-700">{result.summary.profiles_evaluated}</p>
              </div>
              <div className="border rounded-lg p-3 text-center bg-emerald-50">
                <p className="text-xs text-muted-foreground">{result.dry_run ? "Would Generate" : "Generated"}</p>
                <p className="text-2xl font-bold text-emerald-700">{result.summary.generated}</p>
              </div>
              <div className="border rounded-lg p-3 text-center bg-gray-50">
                <p className="text-xs text-muted-foreground">Skipped</p>
                <p className="text-2xl font-bold text-gray-600">{result.summary.skipped}</p>
              </div>
              <div className={`border rounded-lg p-3 text-center ${result.summary.errors > 0 ? "bg-red-50" : "bg-emerald-50"}`}>
                <p className="text-xs text-muted-foreground">Errors</p>
                <p className={`text-2xl font-bold ${result.summary.errors > 0 ? "text-red-700" : "text-emerald-700"}`}>
                  {result.summary.errors}
                </p>
              </div>
            </div>

            {/* Generated */}
            {result.results.generated.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  {result.dry_run ? "Would Generate" : "Generated"} ({result.results.generated.length})
                </p>
                <div className="space-y-2 max-h-60 overflow-y-auto bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  {result.results.generated.map((inv, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-emerald-100">
                      <div className="flex justify-between items-start">
                        <p className="font-semibold">{inv.resident_name}</p>
                        <Badge className={`text-xs ${inv.status === "dry_run" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>
                          {inv.status === "dry_run" ? "Dry Run" : "Created"}
                        </Badge>
                      </div>
                      <p className="text-muted-foreground mt-0.5">
                        Period: {inv.billing_period_start} → {inv.billing_period_end}
                      </p>
                      <p className="text-muted-foreground">
                        {inv.rate_type} · {formatCurrency(inv.rate_amount)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Skipped */}
            {result.results.skipped.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-gray-500" />
                  Skipped ({result.results.skipped.length})
                </p>
                <div className="space-y-2 max-h-60 overflow-y-auto bg-gray-50 border border-gray-200 rounded-lg p-3">
                  {result.results.skipped.map((skip, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-gray-100">
                      <p className="font-semibold">{skip.resident_name || skip.resident_id}</p>
                      <p className="font-mono bg-gray-100 px-1 py-0.5 rounded inline-block mt-0.5 text-gray-700">
                        {skip.reason_skipped}
                      </p>
                      {skip.next_invoice_date && (
                        <p className="text-muted-foreground mt-0.5">Next scheduled: {skip.next_invoice_date}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Errors */}
            {result.results.errors.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-red-600" />
                  Errors ({result.results.errors.length})
                </p>
                <div className="space-y-2 max-h-60 overflow-y-auto bg-red-50 border border-red-200 rounded-lg p-3">
                  {result.results.errors.map((err, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-red-100">
                      <p className="font-semibold text-red-700">{err.profile_id}</p>
                      <p className="text-red-600">{err.error || err.error_message}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}