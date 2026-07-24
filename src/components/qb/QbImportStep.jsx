/**
 * QbImportStep
 * Step 3: Configure and execute the multi-phase import.
 */
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { AlertTriangle, Play } from "lucide-react";

const PHASES = [
  { id: "A", label: "Residents", description: "Create / merge resident records" },
  { id: "B", label: "Billing Profiles", description: "Attach QB customer profiles to residents" },
  { id: "C", label: "Invoices", description: "Import invoice history" },
  { id: "D", label: "Payments", description: "Import payment history" },
  { id: "E", label: "Notes", description: "Import verbatim QB notes" },
  { id: "F", label: "Vacancy Tracker", description: "Create follow-up items from unmatched vacancies" },
  { id: "G", label: "Fuzzy Duplicates", description: "Create review items for possible duplicates" },
  { id: "H", label: "Audit Log", description: "Archive Cowork's reasoning log" },
];

function generateBatchId() {
  const now = new Date();
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  const date = now.toISOString().slice(0,10).replace(/-/g,"");
  const rand = Math.random().toString(36).slice(2,6).toUpperCase();
  return `QBM-${date}-${rand}`;
}

export default function QbImportStep({ tabs, filename, onComplete, onBack }) {
  const [isPilot, setIsPilot] = useState(false);
  const [running, setRunning] = useState(false);
  const [currentPhase, setCurrentPhase] = useState(null);
  const [error, setError] = useState(null);
  const [batchId] = useState(generateBatchId);

  const handleImport = async () => {
    setRunning(true);
    setError(null);
    try {
      // Show phases cycling for UX
      for (const phase of PHASES) {
        setCurrentPhase(phase.id);
        await new Promise(r => setTimeout(r, 200));
      }
      setCurrentPhase("finalizing");
      const res = await base44.functions.invoke("qbMigrationImport", {
        tabs,
        batch_id: batchId,
        filename,
        is_pilot: isPilot,
      });
      setCurrentPhase(null);
      onComplete({ batchId, summary: res.data.summary, errors: res.data.errors || [], isPilot });
    } catch (err) {
      setCurrentPhase(null);
      setError(err.message || "Import failed");
    }
    setRunning(false);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold mb-1">Step 3: Run Import</h2>
        <p className="text-sm text-muted-foreground">
          Import will process all 8 tabs in strict order. Each phase completes before the next starts.
        </p>
      </div>

      {/* Batch ID */}
      <div className="bg-muted/40 rounded-lg p-4">
        <p className="text-xs text-muted-foreground mb-1">Import Batch ID (save this for rollback reference)</p>
        <p className="font-mono text-sm font-bold text-foreground">{batchId}</p>
      </div>

      {/* Pilot toggle */}
      <div className="flex items-center gap-3 p-4 border rounded-lg">
        <input
          type="checkbox"
          id="pilot-mode"
          checked={isPilot}
          onChange={e => setIsPilot(e.target.checked)}
          className="w-4 h-4"
        />
        <Label htmlFor="pilot-mode" className="cursor-pointer">
          <span className="font-medium">Pilot Mode</span>
          <span className="block text-xs text-muted-foreground mt-0.5">
            Marks this as a pilot import. After success, a banner will appear asking you to verify sample records before importing additional LLCs.
          </span>
        </Label>
      </div>

      {/* Phase list */}
      <div>
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Import Phases</p>
        <div className="space-y-2">
          {PHASES.map((phase) => {
            const isActive = currentPhase === phase.id;
            const isDone = running && PHASES.findIndex(p => p.id === currentPhase) > PHASES.findIndex(p => p.id === phase.id);
            return (
              <div
                key={phase.id}
                className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border transition-colors ${
                  isActive ? "border-primary bg-primary/5" :
                  isDone ? "border-emerald-200 bg-emerald-50" :
                  "border-border bg-muted/20"
                }`}
              >
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                  isActive ? "bg-primary text-primary-foreground" :
                  isDone ? "bg-emerald-500 text-white" :
                  "bg-muted text-muted-foreground"
                }`}>
                  {isActive ? (
                    <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin block" />
                  ) : isDone ? "✓" : phase.id}
                </span>
                <div className="flex-1 min-w-0">
                  <span className="text-sm font-medium text-foreground">{phase.label}</span>
                  <span className="text-xs text-muted-foreground ml-2">{phase.description}</span>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {tabs[phase.id === "A" ? "Residents" : phase.id === "B" ? "Billing_Profiles" : phase.id === "C" ? "Invoices" : phase.id === "D" ? "Payments" : phase.id === "E" ? "Notes" : phase.id === "F" ? "Unmatched_Vacancy_Tracker" : phase.id === "G" ? "Fuzzy_Duplicates" : "Audit_Log"]?.length || 0} rows
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Warning */}
      <div className="flex gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800">
        <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
        <div>
          <p className="font-medium mb-1">This will write data to the CRM.</p>
          <p className="text-xs">All records will be stamped with batch ID <strong className="font-mono">{batchId}</strong> and can be rolled back from the summary screen within 30 days.</p>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <strong>Import error:</strong> {error}
        </div>
      )}

      {currentPhase === "finalizing" && (
        <div className="flex items-center gap-3 p-4 border rounded-lg bg-primary/5 border-primary">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <span className="text-sm font-medium">Finalizing and saving batch record…</span>
        </div>
      )}

      <div className="flex justify-between pt-2">
        <Button variant="outline" onClick={onBack} disabled={running}>← Back</Button>
        <Button onClick={handleImport} disabled={running} className="gap-2 min-w-36">
          {running ? (
            <>
              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              Importing…
            </>
          ) : (
            <>
              <Play className="w-4 h-4" />
              Start Import
            </>
          )}
        </Button>
      </div>
    </div>
  );
}