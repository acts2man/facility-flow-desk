import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { format, startOfYear, endOfYear } from "date-fns";
import { Download, Loader2, CheckCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import PageHeader from "@/components/PageHeader";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import { useLLC } from "@/components/finance/LLCContext";

function FinanceExportInner() {
  const { allLLCs } = useLLC();
  const [selectedLLC, setSelectedLLC] = useState("");
  const [startDate, setStartDate] = useState(format(startOfYear(new Date()), "yyyy-MM-dd"));
  const [endDate,   setEndDate]   = useState(format(endOfYear(new Date()),   "yyyy-MM-dd"));
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [files, setFiles] = useState([]);

  // scoped=false skips the llc_id filter — for GLOBAL tables (e.g. the chart of
  // accounts / expense_category, which is shared across all LLCs and has no
  // llc_id column, so filtering on it would error and yield an empty file).
  async function downloadCSV(entity, filename, { scoped = true, filter = {} } = {}) {
    try {
      const query = scoped ? { llc_id: selectedLLC, ...filter } : { ...filter };
      const data = await base44.entities[entity].filter(query, undefined, 5000);
      if (data && data.length > 0) {
        const csvRows = data.map(row => ({ ...row }));
        const headers = Object.keys(csvRows[0]);
        const rows = csvRows.map(r => headers.map(h => {
          const val = r[h] ?? "";
          const str = String(val);
          return str.includes(",") || str.includes('"') ? `"${str.replace(/"/g, '""')}"` : str;
        }).join(","));
        const csv = [headers.join(","), ...rows].join("\n");
        return { filename, content: csv, rows: data.length };
      }
      return { filename, content: "", rows: 0 };
    } catch {
      return { filename, content: "", rows: 0, error: true };
    }
  }

  // Only tables that actually exist in Supabase. The former Bills / Journal
  // Entries / Journal Lines / Reconciliations / Ledger steps targeted tables that
  // do NOT exist (accounting_bill, journal_entry, journal_line, bank_reconciliation,
  // financial_ledger); the adapter returned [] for each, so they shipped empty
  // CSVs with no error — worse than omitting them from an audit export. Removed.
  // Chart of Accounts is exported UNSCOPED (expense_category is global, no llc_id).
  const STEPS = [
    { label: "Exporting Chart of Accounts...",  fn: () => downloadCSV("ChartOfAccounts", "chart_of_accounts.csv", { scoped: false }) },
    { label: "Exporting Customers...",           fn: () => downloadCSV("AccountingCustomer", "customers.csv") },
    { label: "Exporting Invoices...",            fn: () => downloadCSV("AccountingInvoice", "invoices.csv") },
    { label: "Exporting Payments...",            fn: () => downloadCSV("AccountingPayment", "payments.csv") },
    { label: "Exporting Bank Accounts...",       fn: () => downloadCSV("BankAccount", "bank_accounts.csv") },
  ];

  async function runExport() {
    if (!selectedLLC) return;
    setIsExporting(true);
    setFiles([]);
    setProgress(0);
    const result = [];

    for (let i = 0; i < STEPS.length; i++) {
      setStatus(STEPS[i].label);
      setProgress(Math.round(((i + 1) / (STEPS.length + 1)) * 100));
      const file = await STEPS[i].fn();
      if (file.content) result.push(file);
    }

    // README
    const llc = allLLCs.find(l => (l.llc_id || l.id) === selectedLLC);
    const readme = `AUDIT EXPORT — ${llc?.name || "Unknown LLC"}\nDate Range: ${startDate} to ${endDate}\nGenerated: ${new Date().toISOString()}\n\nFiles:\n${result.map(f => `- ${f.filename} (${f.rows} rows)`).join("\n")}`;
    result.push({ filename: "README.txt", content: readme, rows: 0 });

    setProgress(100);
    setStatus("Export complete!");
    setFiles(result);
    setIsExporting(false);
  }

  function downloadFile(file) {
    const blob = new Blob([file.content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadAll() {
    files.forEach((f, i) => {
      setTimeout(() => downloadFile(f), i * 500);
    });
  }

  return (
    <div>
      <PageHeader title="Export Wizard" description="Export raw accounting data (CSV) for a single LLC" />

      <div className="mb-6">
        {/* Config */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm">Export Configuration</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="text-xs mb-1 block">LLC (required — one at a time)</Label>
              <Select value={selectedLLC} onValueChange={setSelectedLLC}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select LLC..." /></SelectTrigger>
                <SelectContent>
                  {/* Value = canonical custom llc_id (CLAUDE.md §3 rule 3); falls back to entity id only when custom code missing. */}
                  {sortLlcsByLabel(allLLCs).map(l => <SelectItem key={l.id} value={l.llc_id || l.id}>{llcShortName(l)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs mb-1 block">Start Date</Label>
                <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="h-8 text-xs" />
              </div>
              <div>
                <Label className="text-xs mb-1 block">End Date</Label>
                <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="h-8 text-xs" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Data Files Preview */}
      <Card className="mb-6">
        <CardHeader className="pb-3"><CardTitle className="text-sm">Export Contents</CardTitle></CardHeader>
        <CardContent>
          <p className="text-xs font-medium text-muted-foreground mb-2">Data Files (CSV)</p>
          <ul className="space-y-1 text-xs text-foreground">
            {["Chart of Accounts", "Customers", "Invoices", "Payments", "Bank Accounts", "README.txt"].map(f => (
              <li key={f} className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />{f}</li>
            ))}
          </ul>
          <p className="text-[11px] text-muted-foreground mt-3">
            Each file lists only rows with content; empty tables are skipped. Files reflect all data for the
            selected LLC (the date range is recorded in the README but does not yet filter the rows).
          </p>
        </CardContent>
      </Card>

      {/* Export Button & Progress */}
      <Card>
        <CardContent className="p-6">
          {!isExporting && files.length === 0 && (
            <Button size="lg" disabled={!selectedLLC} onClick={runExport} className="w-full sm:w-auto">
              <Download className="w-4 h-4 mr-2" /> Generate Audit Files
            </Button>
          )}

          {isExporting && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
                <span>{status}</span>
              </div>
              <Progress value={progress} className="h-2" />
              <p className="text-xs text-muted-foreground">{progress}% complete</p>
            </div>
          )}

          {!isExporting && files.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">
                <CheckCircle className="w-4 h-4 shrink-0" />
                <span>Export complete! {files.length} files ready for download.</span>
              </div>
              <Button onClick={downloadAll} variant="default" className="gap-2">
                <Download className="w-4 h-4" /> Download All Files ({files.length})
              </Button>
              <div className="space-y-1 max-h-64 overflow-y-auto">
                {files.map(f => (
                  <div key={f.filename} className="flex items-center justify-between py-1.5 px-3 rounded border border-border hover:bg-muted/30">
                    <span className="text-xs font-mono">{f.filename}</span>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => downloadFile(f)}>
                      <Download className="w-3 h-3 mr-1" />Download
                    </Button>
                  </div>
                ))}
              </div>
              <Button variant="outline" size="sm" onClick={() => { setFiles([]); setProgress(0); setStatus(""); }}>
                New Export
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function FinanceExport() {
  return <FinanceWrapper><FinanceExportInner /></FinanceWrapper>;
}