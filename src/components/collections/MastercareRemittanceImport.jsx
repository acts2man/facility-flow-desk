import React, { useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Info, Loader2, Upload } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { parseRemittanceText, SKIP_REASONS } from "@/lib/mastercareRemittanceParse";
import { readRemittanceFile } from "@/lib/mastercareRemittanceFile";
import { buildImportBatchId, importRemittanceBatch } from "@/lib/mastercareRemittanceImport";

/**
 * MasterCare Remittance Import — Screen 1 of the remittance workflow.
 *
 * The weekly self-serve import of MasterCare's payment file: paste the copied
 * email table (or upload the .csv/.xlsx), review what parsed, then
 * "Import & Match" — which inserts the lines (duplicate-safe), runs the
 * existing match_mastercare_remittance() RPC, and creates the promises to pay
 * for whatever matched.
 *
 * Review (resolving `review` / `unmatched` lines) and Post (applying the cash)
 * are separate screens in later PRs — this one only lists them.
 */

const SKIP_LABELS = {
  [SKIP_REASONS.SECTION_HEADER]: "facility section header",
  [SKIP_REASONS.COLUMN_HEADER]: "repeated column header",
  [SKIP_REASONS.NOT_A_DATA_ROW]: "no P-batch invoice number",
  [SKIP_REASONS.INVALID_AMOUNT]: "no readable amount",
  [SKIP_REASONS.DUPLICATE_IN_FILE]: "duplicate line within this file",
};

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const EMPTY_PARSE = { rows: [], skipped: [], warnings: [], duplicateInFileCount: 0 };

export default function MastercareRemittanceImport() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileInputRef = useRef(null);

  const [pasted, setPasted] = useState("");
  const [reportedAt, setReportedAt] = useState(todayLA());
  const [sourceFile, setSourceFile] = useState("");
  const [fileParse, setFileParse] = useState(null); // parse result from an uploaded file
  const [fileError, setFileError] = useState(null);
  const [importError, setImportError] = useState(null);
  const [result, setResult] = useState(null);

  // An uploaded .xlsx has no text form, so it keeps its own parse result. A
  // .csv upload fills the paste box instead and re-parses from there, so the
  // operator can eyeball / fix the raw text before importing.
  const parse = useMemo(() => {
    if (fileParse) return fileParse;
    if (pasted.trim()) return parseRemittanceText(pasted);
    return EMPTY_PARSE;
  }, [fileParse, pasted]);

  const parsedTotal = useMemo(
    () => parse.rows.reduce((s, r) => s + (Number(r.amount) || 0), 0),
    [parse.rows]
  );

  const skipSummary = useMemo(() => {
    const counts = {};
    for (const s of parse.skipped) counts[s.reason] = (counts[s.reason] || 0) + 1;
    return counts;
  }, [parse.skipped]);

  const effectiveSourceFile = sourceFile.trim() || `paste_${String(reportedAt || "").replace(/-/g, "")}`;

  const resetInputs = () => {
    setFileParse(null);
    setFileError(null);
    setImportError(null);
  };

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    // Clear the input so re-picking the same file fires change again.
    e.target.value = "";
    if (!file) return;
    resetInputs();
    setResult(null);
    try {
      const parsed = await readRemittanceFile(file);
      setSourceFile(file.name);
      if (parsed.text != null) {
        // Text source (.csv): show it in the paste box; the memo re-parses it.
        setPasted(parsed.text);
        setFileParse(null);
      } else {
        setPasted("");
        setFileParse({
          rows: parsed.rows,
          skipped: parsed.skipped,
          warnings: parsed.warnings,
          duplicateInFileCount: parsed.duplicateInFileCount,
        });
      }
      if (parsed.rows.length === 0) {
        setFileError(
          `No data rows found in ${file.name}. The parser expects the 8-column MasterCare table (Confirmation no. · Invoice no. · resident · Process date · Currency · Amount · Payment method · Status).`
        );
      }
    } catch (err) {
      setFileError(err?.message || String(err));
    }
  };

  const importMutation = useMutation({
    mutationFn: () =>
      importRemittanceBatch({
        rows: parse.rows,
        reportedAt,
        sourceFile: effectiveSourceFile,
      }),
    onSuccess: (summary) => {
      setResult(summary);
      setImportError(null);
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-ptps"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });
      toast({
        title: "Remittance imported",
        description:
          `${summary.insertedCount} new line${summary.insertedCount === 1 ? "" : "s"}` +
          (summary.duplicateCount > 0 ? ` (${summary.duplicateCount} already imported)` : "") +
          ` · ${summary.batch.autoCount} auto, ${summary.batch.reviewCount} review, ${summary.batch.unmatchedCount} unmatched` +
          ` · ${summary.promises.created} promise${summary.promises.created === 1 ? "" : "s"} created`,
      });
    },
    onError: (err) => {
      setImportError(err?.message || String(err));
      toast({
        title: "Import failed",
        description: err?.message || String(err),
        variant: "destructive",
      });
    },
  });

  const canImport = parse.rows.length > 0 && !!reportedAt && !importMutation.isPending;

  return (
    <div className="space-y-4 pb-8">
      {/* ── Input ─────────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Weekly MasterCare remittance file</CardTitle>
          <p className="text-sm text-muted-foreground">
            Paste the copied email table (tab- or comma-separated) or upload the .csv/.xlsx. Facility
            section headers, repeated column headers, and blank rows are skipped automatically.
            Re-importing the same file is safe — lines already on record are ignored.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-sm" htmlFor="mc-remit-reported-at">
                Report date <span className="text-red-500">*</span>
              </Label>
              <Input
                id="mc-remit-reported-at"
                type="date"
                className="mt-1"
                value={reportedAt}
                onChange={(e) => setReportedAt(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Batch id: <span className="font-mono">{buildImportBatchId(reportedAt) || "—"}</span>
              </p>
            </div>
            <div>
              <Label className="text-sm" htmlFor="mc-remit-source">Source file</Label>
              <Input
                id="mc-remit-source"
                className="mt-1"
                value={sourceFile}
                onChange={(e) => setSourceFile(e.target.value)}
                placeholder={`paste_${String(reportedAt || "").replace(/-/g, "")}`}
              />
              <p className="text-[11px] text-muted-foreground mt-1">Stored on every line for traceability.</p>
            </div>
            <div className="flex items-end">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,.xlsm,text/csv"
                className="hidden"
                onChange={handleFile}
              />
              <Button variant="outline" className="w-full" onClick={() => fileInputRef.current?.click()}>
                <Upload className="w-4 h-4 mr-2" />
                Upload .csv / .xlsx
              </Button>
            </div>
          </div>

          <div>
            <Label className="text-sm" htmlFor="mc-remit-paste">Paste the table</Label>
            <Textarea
              id="mc-remit-paste"
              rows={8}
              className="mt-1 font-mono text-xs"
              value={pasted}
              onChange={(e) => {
                setPasted(e.target.value);
                setFileParse(null);
                setFileError(null);
              }}
              placeholder={"4001459\tP26080402 - 4001459\tA Webb Jul\t8/4/2026\tUSD\t\"7,200.00\"\tePayment\tProcessed"}
            />
          </div>

          {fileParse && (
            <Alert>
              <FileSpreadsheet className="w-4 h-4" />
              <AlertDescription className="text-sm">
                Reading rows from the uploaded workbook. Clear it by pasting into the box above.
              </AlertDescription>
            </Alert>
          )}

          {fileError && (
            <Alert variant="destructive">
              <AlertTriangle className="w-4 h-4" />
              <AlertDescription className="text-sm">{fileError}</AlertDescription>
            </Alert>
          )}

          {/* Parse preview */}
          {parse.rows.length === 0 && !fileError ? (
            <div className="text-sm text-muted-foreground border rounded-md bg-muted/30 p-4 text-center">
              Nothing parsed yet. Paste the table or upload the file to see what will be imported.
            </div>
          ) : parse.rows.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <Badge variant="secondary" className="text-xs">
                  {parse.rows.length} data line{parse.rows.length === 1 ? "" : "s"}
                </Badge>
                <span className="font-medium">{money(parsedTotal)}</span>
                {Object.entries(skipSummary).map(([reason, count]) => (
                  <span key={reason} className="text-xs text-muted-foreground">
                    {count} skipped — {SKIP_LABELS[reason] || reason}
                  </span>
                ))}
              </div>

              {parse.warnings.length > 0 && (
                <Alert>
                  <Info className="w-4 h-4" />
                  <AlertDescription className="text-xs">
                    {parse.warnings.length} line{parse.warnings.length === 1 ? "" : "s"} had an unreadable
                    process date and will import without an expected arrival date (line{" "}
                    {parse.warnings.slice(0, 5).map((w) => w.line).join(", ")}
                    {parse.warnings.length > 5 ? "…" : ""}).
                  </AlertDescription>
                </Alert>
              )}

              <div className="border rounded-md overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50">
                    <tr className="text-left">
                      <th className="px-3 py-2 font-medium">Batch</th>
                      <th className="px-3 py-2 font-medium">Confirmation</th>
                      <th className="px-3 py-2 font-medium">Resident label</th>
                      <th className="px-3 py-2 font-medium">Process date</th>
                      <th className="px-3 py-2 font-medium text-right">Amount</th>
                      <th className="px-3 py-2 font-medium">Method</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {parse.rows.slice(0, 25).map((r, i) => (
                      <tr key={`${r.batch_ref}-${r.confirmation_no}-${i}`}>
                        <td className="px-3 py-1.5 font-mono">{r.batch_ref}</td>
                        <td className="px-3 py-1.5 font-mono">{r.confirmation_no || "—"}</td>
                        <td className="px-3 py-1.5">{r.invoice_label || "—"}</td>
                        <td className="px-3 py-1.5">{r.process_date || "—"}</td>
                        <td className="px-3 py-1.5 text-right">{money(r.amount)}</td>
                        <td className="px-3 py-1.5">{r.payment_method || "—"}</td>
                        <td className="px-3 py-1.5">{r.mc_status || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {parse.rows.length > 25 && (
                <p className="text-xs text-muted-foreground">
                  Showing the first 25 of {parse.rows.length} lines — all of them import.
                </p>
              )}
            </div>
          ) : null}

          {importError && (
            <Alert variant="destructive">
              <AlertTriangle className="w-4 h-4" />
              <AlertDescription className="text-sm">{importError}</AlertDescription>
            </Alert>
          )}

          <div className="flex items-center gap-3">
            <Button onClick={() => importMutation.mutate()} disabled={!canImport}>
              {importMutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Importing &amp; matching…
                </>
              ) : (
                "Import & Match"
              )}
            </Button>
            {parse.rows.length === 0 && (
              <span className="text-xs text-muted-foreground">Load a file to enable the import.</span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* ── Result ────────────────────────────────────────────────────────── */}
      {result && <ImportResult result={result} />}
    </div>
  );
}

function ImportResult({ result }) {
  const { batch, promises } = result;
  const groups = [
    {
      key: "auto",
      title: "Auto-matched",
      rows: batch.rows.filter((r) => r.match_status === "auto"),
      total: batch.autoTotal,
      note: null,
      tone: "text-emerald-700",
    },
    {
      key: "manual",
      title: "Manually matched (earlier)",
      rows: batch.rows.filter((r) => r.match_status === "manual"),
      total: batch.manualTotal,
      note: null,
      tone: "text-emerald-700",
    },
    {
      key: "review",
      title: "Needs review",
      rows: batch.rows.filter((r) => r.match_status === "review"),
      total: batch.reviewTotal,
      note: "Multiple candidate invoices — resolve on the Review screen.",
      tone: "text-amber-700",
    },
    {
      key: "unmatched",
      title: "Unmatched",
      rows: batch.rows.filter((r) => r.match_status === "unmatched"),
      total: batch.unmatchedTotal,
      note: "No invoice matched on last name + amount + period month — resolve on the Review screen.",
      tone: "text-red-700",
    },
  ].filter((g) => g.rows.length > 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          Import complete — <span className="font-mono text-sm">{result.importBatchId}</span>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Imported {result.insertedCount} new line{result.insertedCount === 1 ? "" : "s"} (skipped{" "}
          {result.duplicateCount} duplicate{result.duplicateCount === 1 ? "" : "s"}). Matched:{" "}
          {batch.autoCount} auto, {batch.reviewCount} need review, {batch.unmatchedCount} unmatched.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat label="Lines in file" value={String(result.parsedCount)} sub={money(result.parsedTotal)} />
          <Stat
            label="Auto-matched"
            value={String(batch.autoCount + batch.manualCount)}
            sub={money(batch.autoTotal + batch.manualTotal)}
          />
          <Stat label="Need review" value={String(batch.reviewCount)} sub={money(batch.reviewTotal)} />
          <Stat label="Unmatched" value={String(batch.unmatchedCount)} sub={money(batch.unmatchedTotal)} />
        </div>

        <Alert>
          <Info className="w-4 h-4" />
          <AlertDescription className="text-sm">
            {promises.created} promise{promises.created === 1 ? "" : "s"} to pay created ({money(promises.total)})
            {promises.skippedExisting > 0 && ` · ${promises.skippedExisting} already existed`}
            {promises.noCaseLink > 0 && ` · ${promises.noCaseLink} not linked to a collection case`}.
            All promises are recorded as <strong>pending</strong>; MasterCare's own state is on{" "}
            <code className="text-xs">mc_remit_status</code>.
          </AlertDescription>
        </Alert>

        {groups.map((g) => (
          <div key={g.key} className="space-y-2">
            <div className="flex items-baseline justify-between">
              <h3 className={`text-sm font-semibold ${g.tone}`}>
                {g.title} · {g.rows.length} line{g.rows.length === 1 ? "" : "s"} · {money(g.total)}
              </h3>
            </div>
            {g.note && <p className="text-xs text-muted-foreground">{g.note}</p>}
            <div className="border rounded-md overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr className="text-left">
                    <th className="px-3 py-2 font-medium">Resident label</th>
                    <th className="px-3 py-2 font-medium text-right">Amount</th>
                    <th className="px-3 py-2 font-medium">MC status</th>
                    <th className="px-3 py-2 font-medium">Expected arrival</th>
                    <th className="px-3 py-2 font-medium">Matched invoice</th>
                    <th className="px-3 py-2 font-medium">Confidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {g.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-1.5">
                        {r.invoice_label || "—"}
                        <span className="text-muted-foreground font-mono ml-2">
                          {r.batch_ref} - {r.confirmation_no}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-right">{money(r.amount)}</td>
                      <td className="px-3 py-1.5">{r.mc_status || "—"}</td>
                      <td className="px-3 py-1.5">{r.expected_arrival_date || "—"}</td>
                      <td className="px-3 py-1.5 font-mono">
                        {r.matched_invoice_id
                          ? result.invoiceById?.[r.matched_invoice_id]?.number || "matched"
                          : "—"}
                      </td>
                      <td className="px-3 py-1.5">
                        {r.match_confidence || "—"}
                        {r.match_notes ? (
                          <span className="text-muted-foreground"> · {r.match_notes}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}

        {batch.rows.length === 0 && (
          <div className="text-sm text-muted-foreground border rounded-md bg-muted/30 p-4 text-center">
            No lines to display for this batch.
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="border rounded-md p-3">
      <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
      <p className="text-xl font-bold mt-0.5">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}
