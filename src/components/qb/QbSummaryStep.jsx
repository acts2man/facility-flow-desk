/**
 * QbSummaryStep
 * Step 4: Post-import summary with rollback, follow-ups, and batch viewer.
 */
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { CheckCircle2, AlertTriangle, Download, RotateCcw, ExternalLink, Users, Receipt, CreditCard, StickyNote, AlertOctagon } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";

function downloadCsv(rows, filename) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const csv = [headers.join(","), ...rows.map(r => headers.map(h => `"${String(r[h]||"").replace(/"/g,'""')}"`).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
  a.download = filename;
  a.click();
}

function MetricCard({ icon: MetricIcon, color, label, created, merged, skipped, updated }) {
  const Icon = MetricIcon;
  return (
    <div className="border border-border rounded-lg p-4">
      <div className={`flex items-center gap-2 mb-3 text-sm font-semibold ${color}`}>
        <Icon className="w-4 h-4" /> {label}
      </div>
      <div className="space-y-1 text-xs">
        {created !== undefined && <div className="flex justify-between"><span className="text-muted-foreground">Created</span><span className="font-semibold text-emerald-700">{created}</span></div>}
        {merged !== undefined && <div className="flex justify-between"><span className="text-muted-foreground">Merged</span><span className="font-semibold text-blue-700">{merged}</span></div>}
        {updated !== undefined && <div className="flex justify-between"><span className="text-muted-foreground">Updated</span><span className="font-semibold text-blue-700">{updated}</span></div>}
        {skipped !== undefined && <div className="flex justify-between"><span className="text-muted-foreground">Skipped</span><span className="font-semibold text-muted-foreground">{skipped}</span></div>}
      </div>
    </div>
  );
}

export default function QbSummaryStep({ batchId, summary, errors, isPilot, onNewImport }) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [rollbackInput, setRollbackInput] = useState("");
  const [rollbackReason, setRollbackReason] = useState("");
  const [rollbackLoading, setRollbackLoading] = useState(false);
  const [rolled, setRolled] = useState(false);
  const [rollbackMessage, setRollbackMessage] = useState("");

  const s = summary || {};

  const handleRollback = async () => {
    if (rollbackInput !== batchId) {
      toast({ title: "Batch ID doesn't match", variant: "destructive" });
      return;
    }
    setRollbackLoading(true);
    try {
      const res = await base44.functions.invoke("qbMigrationRollback", { batch_id: batchId, reason: rollbackReason });
      setRollbackMessage(res.data.message || "Rollback completed.");
      setRolled(true);
      setRollbackOpen(false);
    } catch (err) {
      toast({ title: "Rollback failed", description: err.message, variant: "destructive" });
    }
    setRollbackLoading(false);
  };

  return (
    <div className="space-y-6">
      {/* Pilot banner */}
      {isPilot && !rolled && (
        <div className="p-4 rounded-lg bg-blue-50 border border-blue-200">
          <p className="text-sm font-semibold text-blue-800 mb-1">🏁 Pilot import successful.</p>
          <p className="text-sm text-blue-700">
            Verify Residents, Billing Profiles, Invoices, and Payments under a few sample residents before importing additional LLCs.
            If anything looks wrong, use the <strong>Roll Back</strong> button below — this is a soft-delete and is fully reversible within 30 days.
          </p>
        </div>
      )}

      {rolled && rollbackMessage && (
        <div className="p-4 rounded-lg bg-amber-50 border border-amber-200">
          <p className="text-sm font-semibold text-amber-800 mb-1">Rollback complete</p>
          <p className="text-sm text-amber-700">{rollbackMessage}</p>
        </div>
      )}

      <div className="flex items-center gap-3">
        <div className={`p-3 rounded-full ${errors.length === 0 ? "bg-emerald-100" : "bg-amber-100"}`}>
          {errors.length === 0
            ? <CheckCircle2 className="w-6 h-6 text-emerald-600" />
            : <AlertTriangle className="w-6 h-6 text-amber-600" />
          }
        </div>
        <div>
          <h2 className="text-lg font-semibold">
            {errors.length === 0 ? "Import Complete!" : "Import Complete (with errors)"}
          </h2>
          <p className="text-xs text-muted-foreground font-mono">Batch: {batchId}</p>
        </div>
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <MetricCard icon={Users} color="text-blue-700" label="Residents"
          created={s.residents_created} merged={s.residents_merged} skipped={s.residents_skipped} />
        <MetricCard icon={Users} color="text-purple-700" label="Billing Profiles"
          created={s.billing_profiles_created} merged={s.billing_profiles_merged} skipped={s.billing_profiles_skipped} />
        <MetricCard icon={Receipt} color="text-orange-700" label="Invoices"
          created={s.invoices_created} updated={s.invoices_updated} skipped={s.invoices_skipped} />
        <MetricCard icon={CreditCard} color="text-green-700" label="Payments"
          created={s.payments_created} skipped={s.payments_skipped} />
        <MetricCard icon={StickyNote} color="text-slate-700" label="Notes"
          created={s.notes_created} />
        <MetricCard icon={AlertOctagon} color="text-amber-700" label="Follow-Ups"
          created={s.follow_ups_created} />
      </div>

      {/* Misc counts */}
      <div className="grid grid-cols-3 gap-3 text-sm">
        <div className="border rounded-lg p-3 text-center">
          <p className="text-xl font-bold text-slate-700">{s.audit_log_entries || 0}</p>
          <p className="text-xs text-muted-foreground mt-0.5">Audit Log Entries</p>
        </div>
        <div className={`border rounded-lg p-3 text-center ${errors.length > 0 ? "border-red-200 bg-red-50" : ""}`}>
          <p className={`text-xl font-bold ${errors.length > 0 ? "text-red-700" : "text-muted-foreground"}`}>{errors.length}</p>
          <p className="text-xs text-muted-foreground mt-0.5">Total Errors</p>
        </div>
      </div>

      {/* Errors list */}
      {errors.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-sm font-semibold text-red-700">Import Errors</p>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadCsv(errors, `import_errors_${batchId}.csv`)}>
              <Download className="w-3.5 h-3.5" /> Download Error Report
            </Button>
          </div>
          <div className="space-y-1 max-h-48 overflow-y-auto border rounded-lg p-3 bg-red-50">
            {errors.map((e, i) => (
              <p key={i} className="text-xs text-red-800"><strong>{e.phase} row {e.row}:</strong> {e.message}</p>
            ))}
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap gap-3 pt-2 border-t">
        <Button variant="outline" onClick={() => navigate("/migration-follow-ups")} className="gap-2">
          <ExternalLink className="w-4 h-4" /> View Migration Follow-Ups
        </Button>
        <Button variant="outline" onClick={() => navigate("/residents")} className="gap-2">
          <ExternalLink className="w-4 h-4" /> View Residents
        </Button>
        <Button variant="outline" onClick={onNewImport} className="gap-2">
          New Import
        </Button>
        {!rolled && (
          <Button variant="destructive" className="gap-2 ml-auto" onClick={() => setRollbackOpen(true)}>
            <RotateCcw className="w-4 h-4" /> Roll Back This Import
          </Button>
        )}
      </div>

      {/* Rollback dialog */}
      {rollbackOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-background rounded-xl shadow-2xl border border-border p-6 w-full max-w-md space-y-4">
            <h3 className="text-lg font-semibold text-destructive">Roll Back Migration Batch</h3>
            <p className="text-sm text-muted-foreground">
              This will soft-delete all records stamped with batch <strong className="font-mono">{batchId}</strong>.
              Records can be restored from Admin → Data Tools → Recycle Bin within 30 days.
            </p>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Type the batch ID to confirm: <span className="font-mono text-destructive">{batchId}</span>
                </label>
                <input
                  value={rollbackInput}
                  onChange={e => setRollbackInput(e.target.value)}
                  className="w-full border border-input rounded-md px-3 py-2 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-ring"
                  placeholder={batchId}
                />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">Reason (optional)</label>
                <textarea
                  value={rollbackReason}
                  onChange={e => setRollbackReason(e.target.value)}
                  className="w-full border border-input rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring min-h-[80px]"
                  placeholder="Explain why you are rolling back this import…"
                />
              </div>
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setRollbackOpen(false)} disabled={rollbackLoading}>Cancel</Button>
              <Button
                variant="destructive"
                onClick={handleRollback}
                disabled={rollbackInput !== batchId || rollbackLoading}
                className="gap-2"
              >
                {rollbackLoading
                  ? <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> Rolling back…</>
                  : <><RotateCcw className="w-4 h-4" /> Confirm Rollback</>
                }
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}