/**
 * QbValidationStep
 * Step 2: Run pre-import validation and display results.
 */
import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, Download, ChevronDown, ChevronRight } from "lucide-react";

function downloadCsv(rows, filename) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const csv = [headers.join(","), ...rows.map(r => headers.map(h => `"${String(r[h] || "").replace(/"/g, '""')}"`).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
  a.download = filename;
  a.click();
}

function TabSummaryRow({ tabName, summary, errors }) {
  const [open, setOpen] = useState(false);
  const tabErrors = errors.filter(e => e.tab === tabName);

  return (
    <div className="border border-border rounded-lg overflow-hidden mb-2">
      <button
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/30 transition-colors text-left"
        onClick={() => setOpen(v => !v)}
      >
        <div className="flex items-center gap-3">
          {tabErrors.length > 0
            ? <AlertTriangle className="w-4 h-4 text-red-500" />
            : <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          }
          <span className="font-medium text-sm">{tabName}</span>
          <span className="text-xs text-muted-foreground">{summary.total} rows</span>
          {tabErrors.length > 0 && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-medium">
              {tabErrors.length} error{tabErrors.length !== 1 ? "s" : ""}
            </span>
          )}
          {(summary.warnings || 0) > 0 && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">
              {summary.warnings} warning{summary.warnings !== 1 ? "s" : ""}
            </span>
          )}
        </div>
        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
      </button>
      {open && tabErrors.length > 0 && (
        <div className="border-t bg-red-50 px-4 py-3 space-y-1">
          {tabErrors.map((e, i) => (
            <div key={i} className="text-xs text-red-800">
              <strong>Row {e.row}:</strong> {e.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function QbValidationStep({ tabs, filename, onBack, onProceed }) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    async function validate() {
      setLoading(true);
      setError(null);
      try {
        const res = await base44.functions.invoke("qbMigrationValidate", { tabs });
        setResult(res.data);
      } catch (err) {
        setError(err.message);
      }
      setLoading(false);
    }
    validate();
  }, []);

  const handleDownloadReport = () => {
    if (!result) return;
    const rows = [
      ...(result.errors || []).map(e => ({ type: "ERROR", tab: e.tab, row: e.row, message: e.message })),
      ...(result.warnings || []).map(w => ({ type: "WARNING", tab: w.tab, row: w.row, message: w.message })),
    ];
    downloadCsv(rows, `validation_report_${filename.replace(".xlsx","")}.csv`);
  };

  const tabSummaries = result?.tab_summaries || {};
  const errors = result?.errors || [];
  const warnings = result?.warnings || [];
  const facilityMismatches = result?.facility_mismatches || [];
  const llcMismatches = result?.llc_mismatches || [];
  const canProceed = result && !result.blocking;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold mb-1">Step 2: Pre-Import Validation</h2>
        <p className="text-sm text-muted-foreground">
          Checking <strong>{filename}</strong> for errors before any data is written.
        </p>
      </div>

      {loading && (
        <div className="flex items-center gap-3 p-6 border rounded-lg bg-muted/20">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-muted-foreground">Running validation checks…</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <strong>Validation failed:</strong> {error}
        </div>
      )}

      {result && !loading && (
        <>
          {/* Summary bar */}
          <div className="grid grid-cols-3 gap-3">
            <div className={`rounded-lg p-4 text-center border ${errors.length > 0 ? "bg-red-50 border-red-200" : "bg-emerald-50 border-emerald-200"}`}>
              <p className={`text-3xl font-bold ${errors.length > 0 ? "text-red-700" : "text-emerald-700"}`}>{errors.length}</p>
              <p className="text-xs font-medium mt-1">{errors.length > 0 ? "Blocking Errors" : "Errors — Clear!"}</p>
            </div>
            <div className={`rounded-lg p-4 text-center border ${warnings.length > 0 ? "bg-amber-50 border-amber-200" : "bg-muted border-border"}`}>
              <p className={`text-3xl font-bold ${warnings.length > 0 ? "text-amber-700" : "text-muted-foreground"}`}>{warnings.length}</p>
              <p className="text-xs font-medium mt-1">Warnings</p>
            </div>
            <div className="rounded-lg p-4 text-center border bg-muted border-border">
              <p className="text-3xl font-bold text-foreground">
                {Object.values(tabSummaries).reduce((s, t) => s + (t.total || 0), 0)}
              </p>
              <p className="text-xs font-medium mt-1">Total Rows</p>
            </div>
          </div>

          {/* Per-tab results */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Tab Validation Results</p>
            {Object.entries(tabSummaries).map(([tabName, summary]) => (
              <TabSummaryRow key={tabName} tabName={tabName} summary={summary} errors={errors} />
            ))}
          </div>

          {/* Facility mismatches */}
          {facilityMismatches.length > 0 && (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200">
              <p className="text-sm font-semibold text-red-800 mb-2">
                <AlertTriangle className="w-4 h-4 inline mr-1" />
                {facilityMismatches.length} Facility Name{facilityMismatches.length > 1 ? "s" : ""} Not Found in CRM
              </p>
              <p className="text-xs text-red-700 mb-2">Create or fix these facilities in the CRM before importing:</p>
              <ul className="list-disc list-inside space-y-0.5">
                {facilityMismatches.map(f => <li key={f} className="text-xs text-red-700 font-mono">{f}</li>)}
              </ul>
            </div>
          )}

          {/* LLC mismatches */}
          {llcMismatches.length > 0 && (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200">
              <p className="text-sm font-semibold text-red-800 mb-2">
                <AlertTriangle className="w-4 h-4 inline mr-1" />
                {llcMismatches.length} LLC Name{llcMismatches.length > 1 ? "s" : ""} Not Found in CRM
              </p>
              <ul className="list-disc list-inside space-y-0.5">
                {llcMismatches.map(l => <li key={l} className="text-xs text-red-700 font-mono">{l}</li>)}
              </ul>
            </div>
          )}

          {/* Warnings section */}
          {warnings.length > 0 && (
            <div className="p-4 rounded-lg bg-amber-50 border border-amber-200">
              <p className="text-sm font-semibold text-amber-800 mb-2">Warnings (non-blocking)</p>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {warnings.map((w, i) => (
                  <p key={i} className="text-xs text-amber-700"><strong>{w.tab} row {w.row}:</strong> {w.message}</p>
                ))}
              </div>
            </div>
          )}

          {canProceed && (
            <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <p className="text-sm text-emerald-800">Validation passed. You can proceed to import.</p>
            </div>
          )}
        </>
      )}

      <div className="flex items-center justify-between pt-2">
        <Button variant="outline" onClick={onBack}>← Back</Button>
        <div className="flex gap-2">
          {result && (errors.length > 0 || warnings.length > 0) && (
            <Button variant="outline" onClick={handleDownloadReport} className="gap-2">
              <Download className="w-4 h-4" />
              Download Validation Report
            </Button>
          )}
          <Button onClick={onProceed} disabled={!canProceed || loading}>
            Proceed to Import →
          </Button>
        </div>
      </div>
    </div>
  );
}