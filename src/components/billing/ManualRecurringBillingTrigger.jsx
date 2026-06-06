/**
 * ManualRecurringBillingTrigger
 * UI control to manually trigger recurring billing
 * Shows generated invoices and detailed logging
 */
import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { Play, AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { formatCurrency } from "@/lib/financeUtils";

export default function ManualRecurringBillingTrigger() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [ignoreBillingDate, setIgnoreBillingDate] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const [result, setResult] = useState(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await base44.functions.invoke("manualRecurringBillingRun", {
        ignore_billing_date: ignoreBillingDate,
        dry_run: dryRun,
        // Scope filters can be added when needed for targeted testing
        // resident_ids: ["res_123"],
        // facility_ids: ["fac_456"],
        // billing_profile_ids: ["bp_789"],
      });
      return res.data;
    },
    onSuccess: (data) => {
      setResult(data);
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles"] });
      toast({
        title: dryRun ? "Dry run completed" : "Recurring billing triggered",
        description: `${data.summary.generated} invoices ${dryRun ? "would be" : "were"} generated`,
      });
    },
    onError: (err) => {
      toast({
        title: "Error",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Manual Recurring Billing Trigger</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Controls */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 p-2 bg-muted/50 rounded">
              <Checkbox
                id="ignore-date"
                checked={ignoreBillingDate}
                onCheckedChange={setIgnoreBillingDate}
              />
              <label htmlFor="ignore-date" className="text-sm font-medium cursor-pointer flex-1">
                Ignore billing date (run now)
              </label>
              <span className="text-xs text-muted-foreground">
                {ignoreBillingDate ? "Will generate all eligible invoices regardless of schedule" : "Respects next_invoice_date"}
              </span>
            </div>

            <div className="flex items-center gap-2 p-2 bg-amber-50 border border-amber-200 rounded">
              <Checkbox
                id="dry-run"
                checked={dryRun}
                onCheckedChange={setDryRun}
              />
              <label htmlFor="dry-run" className="text-sm font-medium cursor-pointer flex-1">
                Dry run (preview only)
              </label>
              <span className="text-xs text-amber-700">
                {dryRun ? "No invoices will be saved" : "Invoices will be created"}
              </span>
            </div>
          </div>

          {/* Action button */}
          <Button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
            className="w-full gap-2"
            variant={dryRun ? "outline" : "default"}
          >
            <Play className="w-4 h-4" />
            {mutation.isPending ? "Running..." : `${dryRun ? "Preview" : "Run"} Recurring Billing`}
          </Button>
        </CardContent>
      </Card>

      {/* Results */}
      {result && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Results</CardTitle>
              <span className="text-xs text-muted-foreground">{result.run_date}</span>
            </div>
            {result.dry_run && (
              <p className="text-xs text-amber-700 font-medium mt-1">DRY RUN — No invoices saved</p>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Scope summary */}
            {(result.scope_filters?.billing_profile_ids !== "all" ||
              result.scope_filters?.resident_ids !== "all" ||
              result.scope_filters?.facility_ids !== "all") && (
              <div className="text-xs bg-blue-50 border border-blue-200 rounded p-2">
                <p className="font-semibold text-blue-900 mb-1">Active Scope Filters:</p>
                {result.scope_filters?.billing_profile_ids !== "all" && (
                  <p className="text-blue-800">Billing Profiles: {JSON.stringify(result.scope_filters.billing_profile_ids)}</p>
                )}
                {result.scope_filters?.resident_ids !== "all" && (
                  <p className="text-blue-800">Residents: {JSON.stringify(result.scope_filters.resident_ids)}</p>
                )}
                {result.scope_filters?.facility_ids !== "all" && (
                  <p className="text-blue-800">Facilities: {JSON.stringify(result.scope_filters.facility_ids)}</p>
                )}
              </div>
            )}

          {/* Summary stats */}
            <div className="grid grid-cols-4 gap-2">
              <div className="border rounded-lg p-3 bg-blue-50">
                <p className="text-xs text-muted-foreground">Evaluated</p>
                <p className="text-2xl font-bold text-blue-700">{result.summary.profiles_evaluated}</p>
              </div>
              <div className="border rounded-lg p-3 bg-emerald-50">
                <p className="text-xs text-muted-foreground">Generated</p>
                <p className="text-2xl font-bold text-emerald-700">{result.summary.generated}</p>
              </div>
              <div className="border rounded-lg p-3 bg-gray-50">
                <p className="text-xs text-muted-foreground">Skipped</p>
                <p className="text-2xl font-bold text-gray-700">{result.summary.skipped}</p>
              </div>
              <div className={`border rounded-lg p-3 ${result.summary.errors > 0 ? 'bg-red-50' : 'bg-emerald-50'}`}>
                <p className="text-xs text-muted-foreground">Errors</p>
                <p className={`text-2xl font-bold ${result.summary.errors > 0 ? 'text-red-700' : 'text-emerald-700'}`}>{result.summary.errors}</p>
              </div>
            </div>

            {/* Generated invoices */}
            {result.results.generated.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  Generated ({result.results.generated.length})
                </p>
                <div className="space-y-2 bg-emerald-50 border border-emerald-200 rounded-lg p-3 max-h-64 overflow-y-auto">
                  {result.results.generated.map((inv, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-emerald-100">
                      <div className="flex justify-between items-start mb-1">
                        <p className="font-medium">{inv.resident_name}</p>
                        <span className={`font-mono text-xs ${inv.status === "dry_run" ? "text-amber-600" : "text-emerald-700"}`}>
                          {inv.status === "dry_run" ? "DRY_RUN" : `INV-${inv.invoice_id?.slice(0, 8)}`}
                        </span>
                      </div>
                      <p className="text-muted-foreground">Period: {inv.billing_period_start} to {inv.billing_period_end}</p>
                      <p className="text-muted-foreground">{inv.rate_type} rate: {formatCurrency(inv.rate_amount)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Skipped profiles */}
            {result.results.skipped.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1">
                  <Clock className="w-4 h-4 text-gray-600" />
                  Skipped ({result.results.skipped.length})
                </p>
                <div className="space-y-2 bg-gray-50 border border-gray-200 rounded-lg p-3 max-h-64 overflow-y-auto">
                  {result.results.skipped.map((skip, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-gray-100">
                      <p className="font-medium">{skip.resident_name || skip.resident_id}</p>
                      <p className="text-gray-600 mb-1">Profile: {skip.profile_id}</p>
                      <p className="text-gray-700 font-mono bg-gray-100 px-1 py-0.5 rounded inline-block">
                        {skip.reason_skipped}
                      </p>
                      {skip.billing_period_start && (
                        <p className="text-gray-600 mt-1">Period: {skip.billing_period_start} to {skip.billing_period_end}</p>
                      )}
                      {skip.next_invoice_date && (
                        <p className="text-gray-600">Next scheduled: {skip.next_invoice_date}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Errors */}
            {result.results.errors.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2 flex items-center gap-1">
                  <AlertCircle className="w-4 h-4 text-red-600" />
                  Errors ({result.results.errors.length})
                </p>
                <div className="space-y-2 bg-red-50 border border-red-200 rounded-lg p-3 max-h-64 overflow-y-auto">
                  {result.results.errors.map((err, i) => (
                    <div key={i} className="text-xs p-2 bg-white rounded border border-red-100">
                      <p className="font-medium text-red-700">{err.profile_id}</p>
                      <p className="text-red-600">{err.error}</p>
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