import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { llcShortName } from "@/lib/llcLabel";
import {
  CHUNK_SIZE,
  eligiblePayeeMatchIdsForLlc,
  runPayeeAutoMatchChunked,
  describePayeeRun,
  describePayeeFailures,
  summarizePayeeFailures,
} from "@/lib/postImportMatching";

/**
 * Re-run the payee auto-match (check # -> check register, ACH tail -> vendor)
 * for ONE LLC, on demand — e.g. after an import's auto-match timed out, with
 * no re-import. Two clicks on purpose: "Find rows" only reads (ids of that
 * LLC's pending debits with no payee); "Run" then writes, confident matches
 * only (run_payee_auto_match never auto-applies needs_review rows), in chunks
 * of CHUNK_SIZE so no single request can hit the 8 s statement timeout.
 */
export default function PayeeAutoMatchRerunCard({ defaultLlcId = "" }) {
  const qc = useQueryClient();
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const [llcId, setLlcId] = useState(defaultLlcId || "");
  const [ids, setIds] = useState(null); // null = not looked up yet
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [run, setRun] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => { if (defaultLlcId) setLlcId(defaultLlcId); }, [defaultLlcId]);

  // Failures grouped by the RPC's own error code (partial_failures[].error).
  const failureGroups = run ? summarizePayeeFailures(run.partialFailures) : [];

  const reset = () => { setIds(null); setRun(null); setError(null); setProgress(null); };
  const llcLabel = (() => {
    const l = llcs.find((x) => x.llc_id === llcId || x.id === llcId);
    return l ? `${l.llc_id || ""} — ${llcShortName(l)}` : llcId;
  })();

  const findRows = async () => {
    setBusy(true); setError(null); setRun(null);
    try {
      setIds(await eligiblePayeeMatchIdsForLlc(llcId));
    } catch (err) {
      setError(err?.message || "Could not look up rows");
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    if (!ids?.length) return;
    setBusy(true); setError(null); setProgress({ done: 0, of: Math.ceil(ids.length / CHUNK_SIZE) });
    try {
      const res = await runPayeeAutoMatchChunked(ids, { onProgress: setProgress });
      setRun(res);
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["check-register-all"] });
    } catch (err) {
      setError(err?.message || "Payee auto-match failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <RotateCcw className="w-4 h-4" /> Re-run payee auto-match for one LLC
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Matches that LLC's pending debits with no payee to a check-register entry (check #) or a
          vendor (ACH account tail). Only confident matches are applied; anything ambiguous is left for
          review. Runs {CHUNK_SIZE} rows at a time, so it can't time out. No re-import needed.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={llcId} onValueChange={(v) => { setLlcId(v); reset(); }}>
            <SelectTrigger className="w-72 h-8 text-xs"><SelectValue placeholder="Choose an LLC" /></SelectTrigger>
            <SelectContent>
              {[...llcs].filter((l) => l.llc_id).sort((a, b) => llcShortName(a).localeCompare(llcShortName(b))).map((l) => (
                <SelectItem key={l.id} value={l.llc_id}>{l.llc_id} — {llcShortName(l)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" className="h-8 text-xs" disabled={!llcId || busy} onClick={findRows}>
            {busy && !progress ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
            Find rows
          </Button>
          {ids && ids.length > 0 && !run && (
            <Button size="sm" className="h-8 text-xs" disabled={busy} onClick={runNow}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
              Run auto-match on {ids.length.toLocaleString()} row{ids.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>
        {ids && !run && (
          <p className="text-xs text-muted-foreground">
            {ids.length === 0
              ? `No pending debits without a payee in ${llcLabel}.`
              : `${ids.length.toLocaleString()} pending debit${ids.length === 1 ? "" : "s"} without a payee in ${llcLabel}.`}
          </p>
        )}
        {busy && progress && (
          <p className="text-xs text-muted-foreground">Running… batch {progress.done} of {progress.of}</p>
        )}
        {run && (
          <Alert className={run.chunkErrors.length ? "bg-amber-50 border-amber-200" : "bg-blue-50 border-blue-200"}>
            <AlertDescription className="text-xs">
              <strong>{llcLabel}:</strong> {describePayeeRun(run)}.
              {failureGroups.length > 0 && ` ${describePayeeFailures(run.partialFailures)}`}
              {failureGroups.length > 1 && (
                <ul className="mt-1 list-disc pl-5">
                  {failureGroups.map((g) => (
                    <li key={g.code || "none"}>{g.count.toLocaleString()} {g.label}</li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive"><AlertDescription className="text-xs">{error}</AlertDescription></Alert>
        )}
      </CardContent>
    </Card>
  );
}
