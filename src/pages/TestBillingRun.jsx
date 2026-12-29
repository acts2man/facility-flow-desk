import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { AlertCircle, CheckCircle2, Bug } from "lucide-react";
import { formatCurrency } from "@/lib/financeUtils";
import { residentSearchText } from "@/lib/residentName";

export default function TestBillingRun() {
  const [searchText, setSearchText] = useState("");
  const [selectedResidentId, setSelectedResidentId] = useState("");
  const [simulationDate, setSimulationDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [results, setResults] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const [lastPayload, setLastPayload] = useState(null);

  // Fetch residents for search
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "not-terminal"],
    queryFn: () => base44.entities.Resident.filter({ status: { $nin: ["archived", "deceased", "discharged", "voluntary_left", "evicted"] } }, "-created_date", 200),
  });

  // Filter residents by search
  const filteredResidents = useMemo(() => {
    if (!searchText) return residents.slice(0, 10);
    const lower = searchText.toLowerCase();
    return residents.filter(r =>
      residentSearchText(r).includes(lower) ||
      r.id.includes(lower)
    ).slice(0, 10);
  }, [residents, searchText]);

  // Simulation mutation
  const simulateMutation = useMutation({
    mutationFn: async () => {
      if (!selectedResidentId) throw new Error("Select a resident first");
      const payload = { resident_id: selectedResidentId, simulation_date: simulationDate };
      setLastPayload(payload);
      setErrorMessage(null);
      setResults(null);
      console.log("[TestBillingRun] Invoking simulateRecurringBilling with payload:", payload);
      const res = await base44.functions.invoke("simulateRecurringBilling", payload);
      console.log("[TestBillingRun] Raw response:", res);
      return res.data || res;
    },
    onSuccess: (data) => {
      console.log("[TestBillingRun] Parsed result:", data);
      setResults(data);
    },
    onError: (err) => {
      console.error("[TestBillingRun] Error:", err);
      setErrorMessage(err?.response?.data?.error || err?.message || "Unknown error");
    },
  });
  const selectedResident = residents.find(r => r.id === selectedResidentId);

  return (
    <div className="container max-w-4xl py-6 space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Test Recurring Billing</h1>
        <p className="text-muted-foreground mt-1">Simulate invoice generation for a resident on a specific date</p>
      </div>

      {/* Input Section */}
      <Card className="p-6 space-y-4">
        <div>
          <Label className="text-sm font-medium">Resident *</Label>
          <Input
            type="text"
            placeholder="Search name or ID..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            className="mt-2"
          />
          {searchText && filteredResidents.length > 0 && (
            <div className="mt-2 border rounded-lg bg-white max-h-48 overflow-y-auto">
              {filteredResidents.map(r => (
                <button
                  key={r.id}
                  className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b last:border-0"
                  onClick={() => {
                    setSelectedResidentId(r.id);
                    setSearchText("");
                  }}
                >
                  <span className="font-medium">{r.first_name} {r.last_name}</span>
                  <span className="text-xs text-muted-foreground ml-2">({r.id.slice(0, 8)}...)</span>
                </button>
              ))}
            </div>
          )}
          {selectedResident && (
            <p className="text-sm text-emerald-600 mt-2">✓ {selectedResident.first_name} {selectedResident.last_name}</p>
          )}
        </div>

        <div>
          <Label className="text-sm font-medium">Simulation Date *</Label>
          <Input
            type="date"
            value={simulationDate}
            onChange={(e) => setSimulationDate(e.target.value)}
            className="mt-2"
          />
          <p className="text-xs text-muted-foreground mt-1">Date to test invoice generation</p>
        </div>

        {/* Payload debug info */}
        {lastPayload && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono text-slate-600">
            <p className="font-semibold text-slate-800 mb-1">📤 Last Request Payload:</p>
            <p>resident_id: {lastPayload.resident_id}</p>
            <p>simulation_date: {lastPayload.simulation_date}</p>
          </div>
        )}

        <Button onClick={() => simulateMutation.mutate()} disabled={!selectedResidentId || simulateMutation.isPending} size="lg">
          {simulateMutation.isPending ? "Simulating..." : "Run Simulation"}
        </Button>
      </Card>

      {/* On-screen error display */}
      {errorMessage && (
        <Card className="p-4 border-red-200 bg-red-50">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-red-800">Simulation Failed</p>
              <p className="text-sm text-red-700 mt-1">{errorMessage}</p>
            </div>
          </div>
        </Card>
      )}

      {/* Results Section */}
      {results && (
        <div className="space-y-4">

          {/* Summary Header */}
          <Card className="p-4 border-emerald-200 bg-emerald-50">
            <div className="flex items-center gap-2 mb-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              <h2 className="text-lg font-semibold text-emerald-900">Simulation Complete</h2>
            </div>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div><p className="text-xs text-emerald-700">Resident</p><p className="font-semibold">{results.resident?.name || "—"}</p></div>
              <div><p className="text-xs text-emerald-700">Billing Window</p><p className="font-semibold">{results.billing_window?.start} → {results.billing_window?.end}</p></div>
              <div><p className="text-xs text-emerald-700">Invoice Segments</p><p className="font-semibold">{results.generated?.length || 0} generated / {results.skipped?.length || 0} skipped</p></div>
            </div>
          </Card>

          {/* Assignment Segments */}
          {results.assignment_segments?.length > 0 && (
            <Card className="p-4">
              <h3 className="font-semibold text-sm mb-3">📍 Assignment Segments ({results.assignment_segments.length})</h3>
              <div className="space-y-2">
                {results.assignment_segments.map((seg, i) => (
                  <div key={i} className="flex items-center justify-between text-sm border rounded px-3 py-2 bg-muted/30">
                    <span className="font-medium">{seg.facility_name}</span>
                    <span className="text-muted-foreground text-xs">{seg.period_start} → {seg.period_end}</span>
                    <span className="font-semibold">{seg.days} days</span>
                    {seg.is_gap_fill && <span className="text-xs bg-amber-100 text-amber-700 rounded px-1.5 py-0.5">gap fill</span>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* Active Holds */}
          {results.holds?.length > 0 && (
            <Card className="p-4 border-amber-200 bg-amber-50">
              <h3 className="font-semibold text-sm mb-2 text-amber-900">⚠ Active Holds ({results.holds.length})</h3>
              {results.holds.map((h, i) => (
                <p key={i} className="text-xs text-amber-800">{h.reason} — {h.start?.slice(0,10)} to {h.end?.slice(0,10) || "present"}</p>
              ))}
            </Card>
          )}

          {/* Invoice Breakdown */}
          {results.generated?.length > 0 ? (
            <Card className="p-4">
              <h3 className="font-semibold text-sm mb-3">💰 Invoice Breakdown</h3>
              <div className="space-y-3">
                {results.generated.map((inv, i) => (
                  <div key={i} className="border rounded-lg p-4 bg-muted/30 space-y-2">
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-sm">
                      <div><p className="text-xs text-muted-foreground">Facility</p><p className="font-medium">{inv.facility_name || "—"}</p></div>
                      <div><p className="text-xs text-muted-foreground">Payer</p><p className="font-medium">{inv.payer_name || "—"}</p></div>
                      <div><p className="text-xs text-muted-foreground">Period</p><p className="font-medium text-xs">{inv.period_start} → {inv.period_end}</p></div>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm border-t pt-2">
                      <div><p className="text-xs text-muted-foreground">Total Days</p><p className="font-semibold">{inv.total_days}</p></div>
                      <div><p className="text-xs text-muted-foreground">Billable Days</p><p className="font-semibold">{Math.round((inv.billable_days || inv.total_days) * 10) / 10}</p></div>
                      <div><p className="text-xs text-muted-foreground">Base Amount</p><p className="font-mono">{formatCurrency(inv.base_amount)}</p></div>
                      <div><p className="text-xs text-muted-foreground">Final Amount</p><p className={`font-mono font-bold ${inv.was_adjusted ? "text-orange-600" : "text-emerald-600"}`}>{formatCurrency(inv.final_amount)}</p></div>
                    </div>
                    {inv.was_adjusted && inv.hold_reason && (
                      <div className="bg-amber-50 border border-amber-200 rounded px-2 py-1.5 text-xs text-amber-800">
                        ⚠ {inv.hold_reason}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="mt-3 pt-3 border-t flex justify-between text-sm font-semibold">
                <span>Total</span>
                <span className="text-emerald-700 font-mono">{formatCurrency(results.generated.reduce((s, inv) => s + (inv.final_amount || 0), 0))}</span>
              </div>
            </Card>
          ) : (
            <Card className="p-4 text-center text-sm text-muted-foreground">
              No invoices would be generated on this date.
            </Card>
          )}

          {/* Skipped */}
          {results.skipped?.length > 0 && (
            <Card className="p-4 border-yellow-200 bg-yellow-50">
              <h3 className="font-semibold text-sm text-yellow-900 mb-2">⚠ Skipped ({results.skipped.length})</h3>
              {results.skipped.map((skip, i) => (
                <p key={i} className="text-xs text-yellow-800">{skip.payer_name ? `${skip.payer_name}: ` : ""}{skip.reason}</p>
              ))}
            </Card>
          )}

          {/* Raw JSON for debugging */}
          <details className="border rounded-lg">
            <summary className="p-3 text-xs font-semibold text-muted-foreground cursor-pointer flex items-center gap-1">
              <Bug className="w-3.5 h-3.5" /> Raw JSON Response
            </summary>
            <pre className="p-4 text-xs overflow-auto bg-slate-50 rounded-b-lg max-h-96">{JSON.stringify(results, null, 2)}</pre>
          </details>
        </div>
      )}
    </div>
  );
}