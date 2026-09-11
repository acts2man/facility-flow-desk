import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, AlertTriangle, CheckCircle2, HelpCircle, XCircle, Download } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { parseCsvFile } from "@/lib/csvImport";
import {
  buildImportPreview, resolveRow, summarize, groupKeyOf,
  ROW_STATUS, IMPORT_COLUMNS, CSV_TEMPLATE,
} from "@/lib/paymentReconciliation";
import {
  getStaffForMatching, getLlcsForMatching, revertUnbackedPaid, methodLabel,
} from "@/lib/paymentsData";
import { invalidatePayoutQueries } from "@/lib/payoutQueries";
import { llcShortName } from "@/lib/llcLabel";
import { useRecordContractorPayment } from "@/hooks/usePayoutMutations";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

const IMPORT_REVERT_REASON =
  "Returned to approved so the payment found in the bank statement could be recorded against these days (Payments · Unreconciled · CSV import).";

/**
 * Reconcile the unbacked-paid backlog from a bank statement.
 *
 * Typing 158 person-periods into a dialog one at a time is why this backlog has
 * sat there. The statement already has the answers — this reads it.
 *
 * THE SHAPE OF THE SAFETY: nothing is written until the operator has seen every
 * row bucketed as matched, ambiguous or unmatched. Ambiguities are resolved by
 * the operator from a dropdown of real candidates. Unmatched rows are REPORTED
 * and skipped — never guessed at, because a near-miss on a name records one
 * person's money against another person's period.
 *
 * THE PERIOD PROBLEM: a bank statement has no pay period on it, and
 * record_contractor_payment needs one to know which days it settles. So the
 * period comes from the backlog itself — the worker's open unreconciled periods
 * at that company. Exactly one candidate is a match; more than one is an
 * ambiguity for the operator; none means this payment does not correspond to
 * anything outstanding and the row is reported.
 *
 * Each imported row is written as: return that period's days to approved, then
 * record_contractor_payment against them. Same two steps, same RPCs, as the
 * single-row button — this dialog only decides which rows to run them for.
 */
export default function ImportPaymentsCsvDialog({ groups, onClose, onDone }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  // The same write the dialog uses, so every recorded row refreshes the
  // who-is-owed screens from the mutation's onSuccess. Each row waits for that
  // refetch before the next begins — sequential and bounded to the queries on
  // screen — which keeps the queue behind this dialog truthful while the import
  // runs. A final invalidation below covers the reverts as well.
  const recordM = useRecordContractorPayment();

  const [preview, setPreview] = useState(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);

  const staffQ = useQuery({ queryKey: ["staff-for-matching"], queryFn: getStaffForMatching, staleTime: 5 * 60 * 1000 });
  const llcQ = useQuery({ queryKey: ["llcs-for-matching"], queryFn: getLlcsForMatching, staleTime: 5 * 60 * 1000 });

  const ready = !staffQ.isLoading && !llcQ.isLoading;
  const summary = useMemo(() => (preview ? summarize(preview) : null), [preview]);

  const groupByKey = useMemo(() => {
    const m = new Map();
    (groups || []).forEach((g) => m.set(groupKeyOf(g), g));
    return m;
  }, [groups]);

  async function handleFile(file) {
    if (!file) return;
    setParsing(true); setParseError(null); setResults(null);
    try {
      const { headers, rows } = await parseCsvFile(file);
      const missing = IMPORT_COLUMNS.filter((c) => !headers.map((h) => String(h).trim().toLowerCase()).includes(c));
      if (missing.length) {
        setParseError(`The file is missing these columns: ${missing.join(", ")}. Expected: ${IMPORT_COLUMNS.join(", ")}.`);
        return;
      }
      // Header names are matched case-insensitively; the matcher below reads
      // them by their canonical lowercase name.
      const normalized = rows.map((r) => {
        const out = {};
        Object.entries(r).forEach(([k, v]) => { out[String(k).trim().toLowerCase()] = v; });
        return out;
      });
      setPreview(buildImportPreview({
        rows: normalized,
        staffList: staffQ.data || [],
        llcList: llcQ.data || [],
        groups: groups || [],
      }));
    } catch (e) {
      setParseError(e?.message || String(e));
    } finally {
      setParsing(false);
    }
  }

  function patchRow(i, patch) {
    setPreview((prev) => prev.map((r, idx) => (idx === i ? resolveRow(r, patch, groups || []) : r)));
  }

  function downloadTemplate() {
    const blob = new Blob([CSV_TEMPLATE], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "contractor-payments-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  // One row at a time, in order, each one its own pair of RPC calls. Not
  // batched: a failure on row 40 must leave rows 1-39 recorded and say so,
  // rather than rolling back an afternoon's reconciliation.
  async function runImport() {
    const todo = preview.map((r, i) => ({ r, i })).filter(({ r }) => r.status === ROW_STATUS.MATCHED);
    setRunning(true); setProgress({ done: 0, total: todo.length });
    const done = [];
    for (const { r } of todo) {
      const group = groupByKey.get(r.groupKey);
      if (!group) {
        done.push({ row: r, ok: false, error: "That period is no longer unreconciled — it may have been handled already." });
        setProgress((p) => ({ ...p, done: p.done + 1 }));
        continue;
      }
      try {
        const rev = await revertUnbackedPaid(group.timecard_ids, IMPORT_REVERT_REASON, { dryRun: false });
        if (!rev?.ok) {
          done.push({ row: r, ok: false, error: rev?.error || "The days could not be prepared." });
          setProgress((p) => ({ ...p, done: p.done + 1 }));
          continue;
        }
        const res = await recordM.mutateAsync({
          staffId: r.staffId,
          llcId: r.llcId,
          periodStart: group.period_start,
          periodEnd: group.period_end,
          payDate: r.payDate,
          method: r.method,
          reference: r.reference,
          bankAccountId: null,
          gross: r.amount,
          notes: `Imported from bank statement on ${fmtDate(r.payDate)}.`,
          dryRun: false,
        });
        done.push(res?.ok
          ? { row: r, ok: true, daysSettled: Number(res.timecards_marked) || 0 }
          : { row: r, ok: false, error: res?.error || "The payment was not recorded." });
      } catch (e) {
        done.push({ row: r, ok: false, error: e?.message || String(e) });
      }
      setProgress((p) => ({ ...p, done: p.done + 1 }));
    }
    setResults(done);
    setRunning(false);
    const okCount = done.filter((d) => d.ok).length;
    toast({
      title: `${okCount} payment${okCount === 1 ? "" : "s"} recorded`,
      description: done.length - okCount > 0
        ? `${done.length - okCount} row${done.length - okCount === 1 ? "" : "s"} could not be recorded — see the list.`
        : "Those days are now backed by a payment.",
    });
    // The reverts above changed who is owed too, and a row that failed AFTER
    // its revert left days approved with no payment. One refresh of the root
    // covers both, whatever the mix of outcomes.
    await invalidatePayoutQueries(qc);
    await onDone?.();
  }

  const statusChip = (r) => {
    if (r.status === ROW_STATUS.MATCHED) {
      return <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" /> Matched</span>;
    }
    if (r.status === ROW_STATUS.AMBIGUOUS) {
      return <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400"><HelpCircle className="h-3.5 w-3.5" /> Resolve</span>;
    }
    return <span className="flex items-center gap-1 text-red-700 dark:text-red-400"><XCircle className="h-3.5 w-3.5" /> Unmatched</span>;
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !running) onClose?.(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Import payments from a bank statement</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {!preview && (
            <>
              <p className="text-muted-foreground">
                A CSV with these columns:{" "}
                <code className="rounded bg-muted px-1">{IMPORT_COLUMNS.join(", ")}</code>.
                Workers are matched on their name and their known aka names, companies on
                their name or trading name. Every row is shown to you before anything is
                written.
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <Label className="text-xs">CSV file</Label>
                  <Input
                    type="file"
                    accept=".csv,text/csv"
                    disabled={!ready || parsing}
                    onChange={(e) => handleFile(e.target.files?.[0])}
                  />
                </div>
                <Button variant="outline" size="sm" onClick={downloadTemplate}>
                  <Download className="mr-2 h-4 w-4" /> Template
                </Button>
                {(parsing || !ready) && (
                  <span className="flex items-center gap-2 pb-2 text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {ready ? "Reading the file…" : "Loading workers and companies…"}
                  </span>
                )}
              </div>
              {parseError && (
                <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{parseError}</span>
                </div>
              )}
            </>
          )}

          {preview && !results && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
                  {summary.matched} matched
                </span>
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                  {summary.ambiguous} to resolve
                </span>
                <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-900 dark:bg-red-950/60 dark:text-red-200">
                  {summary.unmatched} unmatched
                </span>
                <span className="text-muted-foreground">
                  of {summary.total} row{summary.total === 1 ? "" : "s"}
                </span>
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-muted/60 text-left">
                      <th className="p-2">#</th>
                      <th className="p-2">Status</th>
                      <th className="p-2">Worker</th>
                      <th className="p-2">Company</th>
                      <th className="p-2">Period settled</th>
                      <th className="p-2">Paid</th>
                      <th className="p-2 text-right">Amount</th>
                      <th className="p-2">Method</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((r, i) => (
                      <tr key={r.lineNumber} className="border-t border-border align-top">
                        <td className="p-2 text-muted-foreground">{r.lineNumber}</td>
                        <td className="p-2 whitespace-nowrap">
                          {statusChip(r)}
                          {r.problem && (
                            <div className="mt-1 max-w-[220px] text-[11px] text-muted-foreground">{r.problem}</div>
                          )}
                        </td>
                        <td className="p-2">
                          {r.staffChoices.length > 1 ? (
                            <Select value={r.staffId || ""} onValueChange={(v) => patchRow(i, { staffId: v })}>
                              <SelectTrigger className="h-8 w-[180px]"><SelectValue placeholder="Pick the worker" /></SelectTrigger>
                              <SelectContent>
                                {r.staffChoices.map((s) => (
                                  <SelectItem key={s.id} value={s.id}>
                                    {s.name}{s.status && s.status !== "active" ? ` (${s.status})` : ""}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <span>{r.workerName || "—"}</span>
                          )}
                        </td>
                        <td className="p-2">
                          {r.llcChoices.length > 1 ? (
                            <Select value={r.llcId || ""} onValueChange={(v) => patchRow(i, { llcId: v })}>
                              <SelectTrigger className="h-8 w-[180px]"><SelectValue placeholder="Pick the company" /></SelectTrigger>
                              <SelectContent>
                                {r.llcChoices.map((l) => (
                                  <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <span>{r.llcName || "—"}</span>
                          )}
                        </td>
                        <td className="p-2">
                          {r.groupChoices.length > 1 ? (
                            <Select value={r.groupKey || ""} onValueChange={(v) => patchRow(i, { groupKey: v })}>
                              <SelectTrigger className="h-8 w-[220px]"><SelectValue placeholder="Pick the period" /></SelectTrigger>
                              <SelectContent>
                                {r.groupChoices.map((g) => (
                                  <SelectItem key={groupKeyOf(g)} value={groupKeyOf(g)}>
                                    {fmtDate(g.period_start)}–{fmtDate(g.period_end)} · {g.days_count}d · {money(g.estimated)}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : r.groupChoices.length === 1 ? (
                            <span className="whitespace-nowrap">
                              {fmtDate(r.groupChoices[0].period_start)}–{fmtDate(r.groupChoices[0].period_end)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="p-2 whitespace-nowrap">{r.payDate ? fmtDate(r.payDate) : "—"}</td>
                        <td className="p-2 text-right">{r.amount == null ? "—" : money(r.amount)}</td>
                        <td className="p-2">{methodLabel(r.method)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {summary.unmatched > 0 && (
                <div className="rounded-md border border-border bg-muted/40 p-2 text-muted-foreground">
                  Unmatched rows are skipped, not guessed at. Fix the name or company in the
                  CSV and import again, or handle those rows one at a time on the tab behind
                  this dialog.
                </div>
              )}

              {running && progress && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Recording {progress.done} of {progress.total}…
                </div>
              )}
            </>
          )}

          {results && (
            <div className="space-y-2">
              <div className="font-semibold">
                {results.filter((d) => d.ok).length} recorded, {results.filter((d) => !d.ok).length} not.
              </div>
              <div className="max-h-[40vh] overflow-y-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {results.map((d, i) => (
                      <tr key={i} className="border-t border-border">
                        <td className="p-2">{d.row.workerName}</td>
                        <td className="p-2">{money(d.row.amount)}</td>
                        <td className="p-2">
                          {!d.ok
                            ? <span className="text-red-700 dark:text-red-400">{d.error}</span>
                            : d.daysSettled > 0
                              ? <span className="text-emerald-700 dark:text-emerald-400">
                                  recorded · {d.daysSettled} day{d.daysSettled === 1 ? "" : "s"} settled
                                </span>
                              : <span className="text-amber-700 dark:text-amber-400">
                                  recorded, but it settled no days — check this one by hand
                                </span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={running}>
            {results ? "Close" : "Cancel"}
          </Button>
          {preview && !results && (
            <Button onClick={runImport} disabled={running || summary.matched === 0}>
              {running && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Record {summary.matched} payment{summary.matched === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
