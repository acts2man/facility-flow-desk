import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { FileBarChart, Play, Trash2, Table, Plus, X, Download } from "lucide-react";

const SOURCES = [
  { value: "Resident", label: "Residents" },
  { value: "AccountingInvoice", label: "Invoices" },
  { value: "AccountingPayment", label: "Payments" },
  { value: "ComplianceTask", label: "Compliance Tasks" },
  { value: "IncidentReport", label: "Incidents" },
  { value: "Facility", label: "Facilities" },
  { value: "Staff", label: "Staff" },
  { value: "BankTransaction", label: "Bank Transactions" },
];

const SOURCE_FIELDS = {
  Resident: ["first_name","last_name","status","gender","move_in_date","created_date","primary_diagnosis","lead_source"],
  AccountingInvoice: ["number","date","due_date","status","total","balance","notes"],
  AccountingPayment: ["payment_date","amount","status","notes"],
  ComplianceTask: ["task_type","status","due_date","care_home_id","completed_by","created_date"],
  IncidentReport: ["incident_type","status","care_home_id","reported_at","description"],
  Facility: ["name","address","administrator_name","administrator_contact"],
  Staff: ["full_name","status","care_home_id"],
  BankTransaction: ["date","amount","description","status"],
};

const OPERATORS = ["equals","contains","starts_with"];

const defaultReport = { name: "", source: "Resident", fields: [], filters: [], sort_field: "", sort_dir: "asc", limit: 100 };

export default function CustomReports() {
  const [showBuilder, setShowBuilder] = useState(false);
  const [report, setReport] = useState(defaultReport);
  const [results, setResults] = useState(null);
  const [activeReport, setActiveReport] = useState(null);
  const [isRunning, setIsRunning] = useState(false);
  const queryClient = useQueryClient();

  const { data: savedReports = [] } = useQuery({
    queryKey: ["custom-reports"],
    queryFn: async () => {
      const all = await base44.entities.ComplianceTask.list();
      return []; // placeholder — ScheduledReport entity not in this app
    }
  });

  // Use localStorage for custom reports since ScheduledReport isn't available
  const [localReports, setLocalReports] = useState(() => {
    try { return JSON.parse(localStorage.getItem("custom_reports") || "[]"); } catch { return []; }
  });

  const saveReport = () => {
    const newReport = { ...report, id: Date.now().toString(), created_date: new Date().toISOString() };
    const updated = [newReport, ...localReports];
    setLocalReports(updated);
    localStorage.setItem("custom_reports", JSON.stringify(updated));
    setShowBuilder(false);
    setReport(defaultReport);
  };

  const deleteReport = (id) => {
    const updated = localReports.filter(r => r.id !== id);
    setLocalReports(updated);
    localStorage.setItem("custom_reports", JSON.stringify(updated));
    if (activeReport?.id === id) { setActiveReport(null); setResults(null); }
  };

  const runReport = async (savedReport) => {
    setIsRunning(true);
    setActiveReport(savedReport);
    try {
      let data = await base44.entities[savedReport.source]?.list("-created_date", savedReport.limit || 100) || [];
      savedReport.filters?.forEach(f => {
        data = data.filter(row => {
          const val = String(row[f.field] ?? "").toLowerCase();
          const fVal = String(f.value || "").toLowerCase();
          if (f.operator === "equals") return val === fVal;
          if (f.operator === "contains") return val.includes(fVal);
          if (f.operator === "starts_with") return val.startsWith(fVal);
          return true;
        });
      });
      if (savedReport.fields?.length) {
        data = data.map(row => {
          const out = {};
          savedReport.fields.forEach(f => { out[f] = row[f]; });
          return out;
        });
      }
      setResults(data);
    } finally {
      setIsRunning(false);
    }
  };

  const exportCSV = () => {
    if (!results?.length) return;
    const headers = Object.keys(results[0]);
    const rows = [headers, ...results.map(r => headers.map(h => `"${String(r[h] ?? "").replace(/"/g, '""')}"`))]
      .map(r => r.join(",")).join("\n");
    const blob = new Blob([rows], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(activeReport?.name || "report").replace(/\s+/g, "_")}-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
  };

  const toggleField = (field) => {
    setReport(r => ({
      ...r,
      fields: r.fields.includes(field) ? r.fields.filter(f => f !== field) : [...r.fields, field]
    }));
  };

  const addFilter = () => setReport(r => ({ ...r, filters: [...r.filters, { field: "", operator: "equals", value: "" }] }));
  const updateFilter = (i, key, val) => setReport(r => ({ ...r, filters: r.filters.map((f, fi) => fi === i ? { ...f, [key]: val } : f) }));
  const removeFilter = (i) => setReport(r => ({ ...r, filters: r.filters.filter((_, fi) => fi !== i) }));

  const availableFields = SOURCE_FIELDS[report.source] || [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between max-md:flex-wrap max-md:gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-gray-800 flex items-center justify-center">
            <FileBarChart className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Custom Reports</h1>
            <p className="text-sm text-gray-500">Build and run custom data reports</p>
          </div>
        </div>
        <Button onClick={() => setShowBuilder(true)} className="gap-2">
          <Plus className="w-4 h-4" /> New Report
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Saved Reports */}
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-gray-700">Saved Reports</h2>
          {localReports.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center border-2 border-dashed border-gray-200 rounded-lg">
              <FileBarChart className="w-8 h-8 text-gray-300 mb-2" />
              <p className="text-sm text-gray-400">No saved reports. Create one.</p>
            </div>
          ) : (
            localReports.map(r => (
              <Card key={r.id} className={`cursor-pointer border transition-all ${activeReport?.id === r.id ? "border-primary ring-1 ring-primary" : "hover:border-gray-300"}`}>
                <CardContent className="p-4">
                  <p className="font-semibold text-sm text-gray-900 truncate">{r.name}</p>
                  <div className="flex items-center gap-2 mt-1">
                    <Badge variant="outline" className="text-xs">{r.source}</Badge>
                    <span className="text-xs text-gray-400">{r.fields?.length || 0} fields</span>
                  </div>
                  <p className="text-xs text-gray-400 mt-1">{r.created_date ? format(new Date(r.created_date), "MMM d, yyyy") : ""}</p>
                  <div className="flex gap-2 mt-3">
                    <Button size="sm" variant="outline" className="gap-1 flex-1" onClick={() => runReport(r)} disabled={isRunning}>
                      <Play className="w-3.5 h-3.5" /> Run
                    </Button>
                    <Button size="sm" variant="ghost" className="text-red-500 hover:text-red-600 hover:bg-red-50" onClick={() => deleteReport(r.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>

        {/* Results */}
        <div className="lg:col-span-2">
          {!results ? (
            <div className="flex flex-col items-center justify-center h-64 border-2 border-dashed border-gray-200 rounded-lg text-center">
              <Table className="w-8 h-8 text-gray-300 mb-2" />
              <p className="text-sm text-gray-400">Select a report and click Run to see results.</p>
            </div>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="flex items-center justify-between p-4 border-b border-gray-100">
                  <div>
                    <p className="font-semibold text-sm">{activeReport?.name}</p>
                    <p className="text-xs text-gray-400">{results.length} rows</p>
                  </div>
                  <Button variant="outline" size="sm" className="gap-1" onClick={exportCSV}>
                    <Download className="w-3.5 h-3.5" /> Export CSV
                  </Button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200 bg-gray-50">
                        {results.length > 0 && Object.keys(results[0]).map(h => (
                          <th key={h} className="text-left py-2 px-3 font-semibold text-gray-500 uppercase whitespace-nowrap">
                            {h.replace(/_/g, " ")}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {results.slice(0, 200).map((row, i) => (
                        <tr key={i} className="border-b border-gray-50 hover:bg-gray-50">
                          {Object.values(row).map((val, j) => (
                            <td key={j} className="py-2 px-3 max-w-[200px] truncate text-gray-700">{String(val ?? "—")}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Builder Dialog */}
      <Dialog open={showBuilder} onOpenChange={setShowBuilder}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>New Custom Report</DialogTitle></DialogHeader>
          <div className="space-y-5 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label>Report Name</Label>
                <Input value={report.name} onChange={e => setReport(r => ({ ...r, name: e.target.value }))} placeholder="My Report" />
              </div>
              <div className="space-y-1">
                <Label>Data Source</Label>
                <Select value={report.source} onValueChange={v => setReport(r => ({ ...r, source: v, fields: [] }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{SOURCES.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Fields to Include</Label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 border rounded-lg bg-gray-50">
                {availableFields.map(f => (
                  <label key={f} className="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox checked={report.fields.includes(f)} onCheckedChange={() => toggleField(f)} />
                    <span className="text-gray-700">{f.replace(/_/g, " ")}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Filters</Label>
                <Button size="sm" variant="outline" className="gap-1 h-7" onClick={addFilter}>
                  <Plus className="w-3 h-3" /> Add Filter
                </Button>
              </div>
              {report.filters.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Select value={f.field} onValueChange={v => updateFilter(i, "field", v)}>
                    <SelectTrigger className="w-36"><SelectValue placeholder="Field" /></SelectTrigger>
                    <SelectContent>{availableFields.map(af => <SelectItem key={af} value={af}>{af}</SelectItem>)}</SelectContent>
                  </Select>
                  <Select value={f.operator} onValueChange={v => updateFilter(i, "operator", v)}>
                    <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                    <SelectContent>{OPERATORS.map(op => <SelectItem key={op} value={op}>{op}</SelectItem>)}</SelectContent>
                  </Select>
                  <Input className="flex-1" value={f.value} onChange={e => updateFilter(i, "value", e.target.value)} placeholder="Value" />
                  <Button size="icon" variant="ghost" className="text-red-500 h-8 w-8" onClick={() => removeFilter(i)}>
                    <X className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-1">
                <Label>Sort By</Label>
                <Select value={report.sort_field} onValueChange={v => setReport(r => ({ ...r, sort_field: v }))}>
                  <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>{availableFields.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Direction</Label>
                <Select value={report.sort_dir} onValueChange={v => setReport(r => ({ ...r, sort_dir: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asc">Ascending</SelectItem>
                    <SelectItem value="desc">Descending</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Max Rows</Label>
                <Input type="number" value={report.limit} onChange={e => setReport(r => ({ ...r, limit: parseInt(e.target.value) || 100 }))} />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => { setShowBuilder(false); setReport(defaultReport); }}>Cancel</Button>
              <Button onClick={saveReport} disabled={!report.name || !report.source}>Save Report</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}