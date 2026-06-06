/**
 * QbFileUploadStep
 * Step 0: Upload the SAC_Resident_Import_Template.xlsx and parse all tabs.
 */
import React, { useState } from "react";
import * as XLSX from "xlsx";
import { Upload, FileSpreadsheet, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";

const REQUIRED_TABS = [
  "Residents", "Billing_Profiles", "Invoices", "Payments",
  "Notes", "Unmatched_Vacancy_Tracker", "Fuzzy_Duplicates", "Audit_Log"
];

function sheetToJson(ws) {
  // Use header row 1 for keys
  return XLSX.utils.sheet_to_json(ws, { defval: "" });
}

export default function QbFileUploadStep({ onParsed }) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState(null);
  const [parsing, setParsing] = useState(false);

  const processFile = (file) => {
    if (!file) return;
    if (!file.name.endsWith(".xlsx") && !file.name.endsWith(".xls")) {
      setError("Please upload an .xlsx file (the SAC_Resident_Import_Template.xlsx).");
      return;
    }
    setParsing(true);
    setError(null);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = XLSX.read(data, { type: "array", cellDates: true });
        const sheetNames = wb.SheetNames;

        // Check for missing required tabs
        const missing = REQUIRED_TABS.filter(t => !sheetNames.includes(t));
        if (missing.length > 0) {
          setError(`Missing required tab${missing.length > 1 ? "s" : ""}: ${missing.map(t => `"${t}"`).join(", ")}. Use the SAC_Resident_Import_Template.xlsx to ensure correct format.`);
          setParsing(false);
          return;
        }

        // Parse all tabs
        const tabs = {};
        for (const name of sheetNames) {
          if (name === "README") { tabs[name] = []; continue; }
          tabs[name] = sheetToJson(wb.Sheets[name]);
        }

        onParsed({ tabs, filename: file.name });
      } catch (err) {
        setError(`Failed to parse file: ${err.message}`);
      }
      setParsing(false);
    };
    reader.readAsArrayBuffer(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    processFile(file);
  };

  const handleFileInput = (e) => {
    processFile(e.target.files?.[0]);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold mb-1">Step 1: Upload QuickBooks Migration Template</h2>
        <p className="text-sm text-muted-foreground">
          Upload the <strong>SAC_Resident_Import_Template.xlsx</strong> produced by Claude Cowork. The file must contain all 8 required tabs.
        </p>
      </div>

      {/* Required tabs list */}
      <div className="bg-muted/40 rounded-lg p-4">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Required Tabs in Template</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {REQUIRED_TABS.map(tab => (
            <div key={tab} className="flex items-center gap-1.5 text-xs text-foreground">
              <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground" />
              {tab}
            </div>
          ))}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground/50" />
            README (optional)
          </div>
        </div>
      </div>

      {/* Drop zone */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`border-2 border-dashed rounded-xl p-12 text-center transition-colors cursor-pointer ${dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-muted/30"}`}
        onClick={() => document.getElementById("qb-xlsx-upload")?.click()}
      >
        <FileSpreadsheet className="w-10 h-10 mx-auto mb-3 text-muted-foreground" />
        {parsing ? (
          <p className="text-sm text-muted-foreground">Parsing workbook…</p>
        ) : (
          <>
            <p className="text-sm font-medium text-foreground mb-1">Drop your .xlsx file here or click to browse</p>
            <p className="text-xs text-muted-foreground">SAC_Resident_Import_Template.xlsx only</p>
          </>
        )}
        <input
          type="file"
          accept=".xlsx,.xls"
          onChange={handleFileInput}
          className="hidden"
          id="qb-xlsx-upload"
        />
      </div>

      {error && (
        <div className="flex gap-3 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <p>{error}</p>
        </div>
      )}
    </div>
  );
}