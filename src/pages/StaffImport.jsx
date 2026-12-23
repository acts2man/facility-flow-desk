import { filterAll } from "@/lib/paginatedFetch";
import React, { useState, useRef, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import {
  Upload, ChevronRight, ChevronLeft, Check,
  AlertCircle, Info, FileText, ShieldCheck, Eye, Users, Ban,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import PageHeader from "@/components/PageHeader";
import { pickableFacilities } from "@/lib/facilityPicker";

// ─── Constants ────────────────────────────────────────────────────────────────

const STEPS = [
  { id: 1, label: "Upload File" },
  { id: 2, label: "Map Fields" },
  { id: 3, label: "Validate" },
  { id: 4, label: "Merge Preview" },
  { id: 5, label: "Import & Summary" },
];

const CONTRACTOR_FIELDS = [
  { key: "_skip",               label: "(Skip this column)" },
  { key: "first_name",          label: "First Name",  required: true },
  { key: "last_name",           label: "Last Name",   required: true },
  { key: "role",                label: "Role (all 7 care-home roles)" },
  { key: "active",              label: "Status (Active → active)" },
  { key: "primary_facility",    label: "Primary Facility" },
  { key: "additional_facilities", label: "Additional Facilities (semicolon-separated)" },
  { key: "phone",               label: "Phone" },
  { key: "email",               label: "Email" },
  { key: "street",              label: "Street Address" },
  { key: "city",                label: "City" },
  { key: "state",               label: "State" },
  { key: "zip",                 label: "ZIP Code" },
  { key: "pay_rate",            label: "Rate Amount" },
  { key: "rate_type",           label: "Rate Type (Per Day → daily)" },
  { key: "pay_frequency",       label: "Pay Frequency (Bi-Weekly → biweekly)" },
  { key: "tin_type",            label: "ID Type (SSN / ITIN)" },
  { key: "tin_encrypted",       label: "ID Number (will be encrypted on import)" },
  { key: "import_notes",        label: "Import Notes" },
];

// Maps CSV role values (case-insensitive) to Staff.role enum values
export const ROLE_MAPPING = {
  "caregiver":               "caregiver",
  "primary caregiver":       "primary_caregiver",
  "licensee":                "licensee",
  "roaming administrator":   "roaming_administrator",
  "stationed administrator": "stationed_administrator",
  "reliever volunteer":      "reliever_volunteer",
  "reliever volunteers":     "reliever_volunteer",
  "care home director":      "care_home_director",
  "care_home_director":      "care_home_director",
};

export function mapRole(csvValue) {
  return ROLE_MAPPING[(csvValue || "").trim().toLowerCase()] || "caregiver";
}

const AUTO_MAP = {
  "first name": "first_name",   "firstname": "first_name",
  "last name": "last_name",     "lastname": "last_name",
  "role": "role",
  "status": "active",
  "primary facility": "primary_facility",
  "additional facilities": "additional_facilities",
  "additional facility": "additional_facilities",
  "phone": "phone",
  "email": "email",
  "street": "street",           "address": "street",
  "city": "city",
  "state": "state",
  "zip": "zip",                 "zip code": "zip",  "postal code": "zip",
  "rate amount": "pay_rate",
  "rate type": "rate_type",
  "pay frequency": "pay_frequency",
  "id type": "tin_type",
  "id number": "tin_encrypted",
  "notes": "import_notes",     "note": "import_notes",
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PREVIEW_ROWS = 10;

const STATUS_CFG = {
  new:            { label: "🟢 New",           cls: "bg-green-100 text-green-700" },
  warning:        { label: "🟡 Warning",       cls: "bg-amber-100 text-amber-700" },
  error:          { label: "🔴 Error",         cls: "bg-red-100 text-red-700" },
  duplicate:      { label: "🔴 Duplicate",     cls: "bg-red-100 text-red-700" },
  do_not_rehire:  { label: "🚫 DO NOT REHIRE", cls: "bg-red-600 text-white" },
};

// Normalize a person's name/email for matching import rows against existing
// DO-NOT-REHIRE staff records.
const dnrNormName = (f, l) => `${(f || "").trim().toLowerCase()} ${(l || "").trim().toLowerCase()}`.trim();
const dnrNormEmail = (e) => (e || "").trim().toLowerCase();

// ─── CSV parser ───────────────────────────────────────────────────────────────

function parseCsv(text) {
  const hasBom = text.charCodeAt(0) === 0xFEFF;
  const cleaned = hasBom ? text.slice(1) : text;
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim());
  if (lines.length === 0) return { headers: [], rows: [], hasBom };

  const parseRow = (line) => {
    const result = [];
    let field = "", inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) { result.push(field.trim()); field = ""; }
      else { field += ch; }
    }
    result.push(field.trim());
    return result;
  };

  return { headers: parseRow(lines[0]), rows: lines.slice(1).map(parseRow), hasBom };
}

function buildInitialMapping(headers) {
  return headers.map(h => AUTO_MAP[h.toLowerCase()] || "_skip");
}

// ─── Stepper header ───────────────────────────────────────────────────────────

function StepperHeader({ currentStep }) {
  return (
    <div className="flex items-center gap-0 mb-8">
      {STEPS.map((step, i) => {
        const done = currentStep > step.id;
        const active = currentStep === step.id;
        return (
          <React.Fragment key={step.id}>
            <div className="flex flex-col items-center">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-colors ${
                done ? "bg-primary border-primary text-primary-foreground" :
                active ? "border-primary text-primary bg-background" :
                "border-muted text-muted-foreground bg-background"
              }`}>
                {done ? <Check className="w-4 h-4" /> : step.id}
              </div>
              <span className={`text-xs mt-1 whitespace-nowrap ${active ? "text-primary font-medium" : "text-muted-foreground max-md:hidden"}`}>
                {step.label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={`flex-1 h-0.5 mx-2 mb-5 max-md:mx-1 ${done ? "bg-primary" : "bg-muted"}`} />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ─── Step 1: Upload File ──────────────────────────────────────────────────────

function Step1Upload({ onParsed }) {
  const [error, setError] = useState(null);
  const [bomWarning, setBomWarning] = useState(false);
  const [parsed, setParsed] = useState(null);
  const [fileName, setFileName] = useState(null);
  const inputRef = useRef();

  const handleFile = (file) => {
    setError(null); setBomWarning(false); setParsed(null);
    if (!file) return;
    if (file.name.match(/\.xlsx?$/i)) {
      setError("Please save your file as CSV (Comma Delimited) before uploading. Excel files are not supported.");
      return;
    }
    if (!file.name.match(/\.csv$/i)) { setError("Only .csv files are accepted."); return; }
    if (file.size > MAX_FILE_BYTES) {
      setError(`File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum size is 10 MB.`);
      return;
    }
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (e) => {
      const result = parseCsv(e.target.result);
      if (result.headers.length === 0) { setError("The file appears to be empty or has no headers."); return; }
      if (result.hasBom) setBomWarning(true);
      setParsed(result);
    };
    reader.readAsText(file, "UTF-8");
  };

  return (
    <div className="space-y-4">
      <div
        className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-10 text-center cursor-pointer hover:border-primary/50 hover:bg-muted/30 transition-colors"
        onClick={() => inputRef.current?.click()}
        onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
        onDragOver={(e) => e.preventDefault()}
      >
        <Upload className="mx-auto w-8 h-8 text-muted-foreground mb-3" />
        <p className="text-sm font-medium">Drop your CSV file here, or <span className="text-primary underline">browse</span></p>
        <p className="text-xs text-muted-foreground mt-1">Accepts .csv only · Max 10 MB</p>
        <input ref={inputRef} type="file" accept=".csv" className="hidden" onChange={e => handleFile(e.target.files[0])} />
      </div>

      {error && (
        <Alert variant="destructive"><AlertCircle className="w-4 h-4" /><AlertDescription>{error}</AlertDescription></Alert>
      )}
      {bomWarning && (
        <Alert><Info className="w-4 h-4" /><AlertDescription>UTF-8 BOM detected and stripped. The file will parse correctly.</AlertDescription></Alert>
      )}

      {parsed && (
        <>
          <div className="flex items-center gap-3">
            <FileText className="w-4 h-4 text-muted-foreground" />
            <span className="text-sm font-medium">{fileName}</span>
            <Badge variant="outline">{parsed.rows.length} rows · {parsed.headers.length} columns</Badge>
          </div>
          <div>
            <p className="text-xs text-muted-foreground mb-2">Preview — first {Math.min(PREVIEW_ROWS, parsed.rows.length)} rows</p>
            <div className="overflow-x-auto rounded-md border text-xs">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs py-2 font-semibold">#</TableHead>
                    {parsed.headers.map((h, i) => <TableHead key={i} className="text-xs py-2 whitespace-nowrap">{h}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parsed.rows.slice(0, PREVIEW_ROWS).map((row, ri) => (
                    <TableRow key={ri}>
                      <TableCell className="py-1 text-muted-foreground">{ri + 1}</TableCell>
                      {parsed.headers.map((_, ci) => (
                        <TableCell key={ci} className="py-1 max-w-[140px] truncate">{row[ci] ?? ""}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
          <div className="flex justify-end">
            <Button onClick={() => onParsed(parsed)}>Continue to Field Mapping <ChevronRight className="w-4 h-4 ml-1" /></Button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Step 2: Map Fields ───────────────────────────────────────────────────────

function Step2MapFields({ parsed, onMapped, onBack }) {
  const [mapping, setMapping] = useState(() => buildInitialMapping(parsed.headers));

  const requiredMapped = CONTRACTOR_FIELDS
    .filter(f => f.required)
    .every(f => mapping.includes(f.key));
  const autoDetectedCount = mapping.filter(m => m !== "_skip").length;

  return (
    <div className="space-y-4">
      <Alert>
        <Info className="w-4 h-4" />
        <AlertDescription>
          {autoDetectedCount} of {parsed.headers.length} columns auto-mapped. Required: <strong>First Name</strong>, <strong>Last Name</strong>.
        </AlertDescription>
      </Alert>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8 text-xs">#</TableHead>
              <TableHead className="text-xs">CSV Column</TableHead>
              <TableHead className="text-xs">Sample Value (row 1)</TableHead>
              <TableHead className="text-xs min-w-[260px]">Maps to Staff Field</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {parsed.headers.map((header, i) => (
              <TableRow key={i} className={mapping[i] === "_skip" ? "opacity-50" : ""}>
                <TableCell className="text-xs text-muted-foreground py-2">{i + 1}</TableCell>
                <TableCell className="text-xs font-medium py-2">{header}</TableCell>
                <TableCell className="text-xs text-muted-foreground py-2 max-w-[160px] truncate">
                  {parsed.rows[0]?.[i] || <span className="italic">empty</span>}
                </TableCell>
                <TableCell className="py-2">
                  <Select value={mapping[i]} onValueChange={(v) => setMapping(prev => { const n = [...prev]; n[i] = v; return n; })}>
                    <SelectTrigger className="h-8 text-xs w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CONTRACTOR_FIELDS.map(f => (
                        <SelectItem key={f.key} value={f.key} className="text-xs">
                          {f.label}{f.required ? " *" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {!requiredMapped && (
        <Alert variant="destructive">
          <AlertCircle className="w-4 h-4" />
          <AlertDescription>Required fields not mapped: <strong>First Name</strong> and <strong>Last Name</strong>.</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
        <Button disabled={!requiredMapped} onClick={() => onMapped(mapping)}>
          Continue to Validate <ChevronRight className="w-4 h-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}

// ─── Step 3 sub-components ────────────────────────────────────────────────────

function SummaryTile({ count, label, color, note }) {
  const cls = {
    green: "bg-green-50 border-green-200 text-green-700",
    red:   "bg-red-50 border-red-200 text-red-700",
    amber: "bg-amber-50 border-amber-200 text-amber-700",
    blue:  "bg-blue-50 border-blue-200 text-blue-700",
  }[color] || "bg-muted border text-muted-foreground";
  return (
    <div className={`border rounded-lg p-3 text-center ${cls}`}>
      <div className="text-2xl font-bold">{count ?? 0}</div>
      <div className="text-xs font-medium mt-0.5 leading-tight">{label}</div>
      {note && <div className="text-xs opacity-70">{note}</div>}
    </div>
  );
}

function CompareField({ label, value }) {
  return (
    <div className="flex gap-2 text-sm mb-2">
      <span className="text-muted-foreground w-28 shrink-0 text-xs">{label}:</span>
      <span className="font-medium text-xs">{value || <span className="italic text-muted-foreground">empty</span>}</span>
    </div>
  );
}

function ReviewDialog({ open, onClose, row, facilityMap }) {
  if (!row) return null;
  const csv = row.mapped || {};
  const crmRec = row.match_record || {};
  const crmFacilities = (crmRec.assigned_facility_ids || [])
    .map(id => facilityMap[id])
    .filter(Boolean)
    .join(", ") || "—";

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Possible Match Review — {row.first_name} {row.last_name}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground mb-4">
          These two records share a similar name (Levenshtein distance ≤ 2). Review and decide whether to import as a new record or skip. Full merge controls come in Prompt 155D.
        </p>
        <div className="grid grid-cols-2 gap-6">
          <div className="bg-blue-50 rounded-lg p-4 border border-blue-100">
            <h3 className="text-sm font-semibold text-blue-800 mb-3">📥 CSV Row (incoming)</h3>
            <CompareField label="First Name"  value={csv.first_name} />
            <CompareField label="Last Name"   value={csv.last_name} />
            <CompareField label="Role"        value={csv.role} />
            <CompareField label="Phone"       value={csv.phone} />
            <CompareField label="Email"       value={csv.email} />
            <CompareField label="Facility"    value={csv.primary_facility} />
          </div>
          <div className="bg-amber-50 rounded-lg p-4 border border-amber-100">
            <h3 className="text-sm font-semibold text-amber-800 mb-3">🗂 Existing Record in CRM</h3>
            <CompareField label="First Name"  value={crmRec.first_name} />
            <CompareField label="Last Name"   value={crmRec.last_name} />
            <CompareField label="Role"        value={crmRec.role} />
            <CompareField label="Phone"       value={crmRec.phone} />
            <CompareField label="Email"       value={crmRec.email} />
            <CompareField label="Facilities"  value={crmFacilities} />
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <Button variant="outline" onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Step 3: Validate ─────────────────────────────────────────────────────────

function Step3Validate({ parsed, mapping, facilities, onValidated, onBack }) {
  const [phase, setPhase] = useState("idle");
  const [results, setResults] = useState(null);
  const [summary, setSummary] = useState(null);
  const [batchId, setBatchId] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [filter, setFilter] = useState("all");
  const [facOverrides, setFacOverrides] = useState({});
  const [reviewRow, setReviewRow] = useState(null);

  const facilityMap = useMemo(
    () => Object.fromEntries(facilities.map(f => [f.id, f.name])),
    [facilities]
  );

  const runValidation = async () => {
    setPhase("loading");
    setErrorMsg(null);
    try {
      const res = await base44.functions.invoke("validateStaffImport", {
        rows: parsed.rows,
        column_mapping: mapping,
        headers: parsed.headers,
      });
      if (res.data?.error) throw new Error(res.data.error);
      const serverResults = res.data.results || [];

      // DO NOT REHIRE hard block (client guard). A "possible match" row is
      // imported as a NEW record by importStaff — that is the silent-reactivation
      // hole for a flagged person. Reject any row that matches an existing
      // DO-NOT-REHIRE staff member, by the server's own match_record OR by
      // name/email against the flagged directory, before it can be imported.
      let flagged = [];
      try {
        flagged = (await filterAll("Staff", { do_not_rehire: true }, undefined)) || [];
      } catch {
        flagged = [];
      }
      const flaggedNames = new Set(flagged.map((s) => dnrNormName(s.first_name, s.last_name)));
      const flaggedEmails = new Set(
        flagged.map((s) => dnrNormEmail(s.contact_email || s.email)).filter(Boolean),
      );
      let dnrCount = 0;
      const results = serverResults.map((r) => {
        const matchFlagged = !!r.match_record?.do_not_rehire;
        const nameHit = flaggedNames.has(dnrNormName(r.first_name, r.last_name));
        const emailHit = flaggedEmails.has(dnrNormEmail(r.email || r.contact_email));
        if (matchFlagged || nameHit || emailHit) {
          dnrCount++;
          return {
            ...r,
            status: "do_not_rehire",
            do_not_rehire_block: true,
            issues: [
              ...(Array.isArray(r.issues) ? r.issues : []),
              {
                severity: "error",
                message:
                  "Matches a staff member flagged DO NOT REHIRE — rejected, not imported. Clear the flag on their staff profile to allow rehire.",
              },
            ],
          };
        }
        return r;
      });

      setResults(results);
      setSummary({ ...(res.data.summary || {}), do_not_rehire: dnrCount });
      setBatchId(res.data.batch_id ?? null);
      setPhase("done");
    } catch (err) {
      setErrorMsg(err.message || "Validation failed");
      setPhase("error");
    }
  };

  const filteredResults = useMemo(() => {
    if (!results) return [];
    switch (filter) {
      case "new":                return results.filter(r => r.status === "new");
      case "warnings":           return results.filter(r => r.status === "warning");
      case "errors_duplicates":  return results.filter(r => r.status === "error" || r.status === "duplicate" || r.do_not_rehire_block);
      case "unassigned":         return results.filter(r => !r.primary_facility_name);
      default:                   return results;
    }
  }, [results, filter]);

  // Only non-duplicate errors block Continue
  const blockingErrorCount = results?.filter(r => r.status === "error").length ?? 0;

  if (phase === "idle" || phase === "error") {
    return (
      <div className="space-y-4">
        <Alert>
          <Info className="w-4 h-4" />
          <AlertDescription>
            Ready to validate <strong>{parsed.rows.length}</strong> rows against the CRM.
            Checks include: missing required fields, phone/email format, facility resolution, and duplicate detection against existing Staff records.
          </AlertDescription>
        </Alert>
        {phase === "error" && errorMsg && (
          <Alert variant="destructive"><AlertCircle className="w-4 h-4" /><AlertDescription>{errorMsg}</AlertDescription></Alert>
        )}
        <div className="flex justify-between">
          <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
          <Button onClick={runValidation}>
            <ShieldCheck className="w-4 h-4 mr-1.5" />
            Validate {parsed.rows.length} Rows
          </Button>
        </div>
      </div>
    );
  }

  if (phase === "loading") {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-4">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-muted-foreground">Validating rows, resolving facilities, checking for duplicates…</p>
      </div>
    );
  }

  // phase === 'done'
  return (
    <div className="space-y-4">
      {/* Summary tiles */}
      <div className="grid grid-cols-5 gap-3 max-md:grid-cols-2">
        <SummaryTile count={summary.new}                label="New"              color="green" note="(will create)" />
        <SummaryTile count={summary.possible_matches}   label="Possible Matches" color="amber" note="(need review)" />
        <SummaryTile count={summary.duplicates}         label="Duplicates"       color="red"   note="(will skip)" />
        <SummaryTile count={summary.errors}             label="Errors"           color="red"   note="(must fix)" />
        <SummaryTile count={summary.unassigned_facility} label="No Facility"     color="blue"  note="(will import unassigned)" />
      </div>

      {blockingErrorCount > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="w-4 h-4" />
          <AlertDescription>
            <strong>{blockingErrorCount} row{blockingErrorCount !== 1 ? "s have" : " has"} errors</strong> that must be fixed
            in your CSV before importing. Errors are typically missing first or last name. Re-upload the corrected file.
          </AlertDescription>
        </Alert>
      )}

      {summary.do_not_rehire > 0 && (
        <Alert variant="destructive">
          <Ban className="w-4 h-4" />
          <AlertDescription>
            <strong>{summary.do_not_rehire} row{summary.do_not_rehire !== 1 ? "s match" : " matches"} a staff member flagged DO NOT REHIRE</strong>{" "}
            and {summary.do_not_rehire !== 1 ? "were" : "was"} rejected — they will NOT be imported or reactivated. To rehire, an
            Executive Director or Office Manager must first clear the DO NOT REHIRE flag on that staff profile.
          </AlertDescription>
        </Alert>
      )}

      {/* Filter buttons */}
      <div className="flex items-center gap-2 flex-wrap">
        {[
          { key: "all",               label: "Show all" },
          { key: "new",               label: "Show 🟢 new only" },
          { key: "warnings",          label: "Show 🟡 warnings only" },
          { key: "errors_duplicates", label: "Show 🔴 errors / duplicates only" },
          { key: "unassigned",        label: "Show unassigned facility only" },
        ].map(({ key, label }) => (
          <Button
            key={key}
            size="sm"
            variant={filter === key ? "default" : "outline"}
            onClick={() => setFilter(key)}
            className="text-xs h-7"
          >
            {label}
          </Button>
        ))}
      </div>

      {/* Results table */}
      <div className="rounded-md border overflow-hidden">
        <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
          <Table>
            <TableHeader className="sticky top-0 bg-background z-10">
              <TableRow>
                <TableHead className="text-xs w-28">Status</TableHead>
                <TableHead className="text-xs">First Name</TableHead>
                <TableHead className="text-xs">Last Name</TableHead>
                <TableHead className="text-xs min-w-[200px]">Primary Facility</TableHead>
                <TableHead className="text-xs w-16 text-center"># Add'l</TableHead>
                <TableHead className="text-xs">Issues</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredResults.map((row) => {
                const sc = STATUS_CFG[row.status] || STATUS_CFG.warning;
                const override = facOverrides[row.rowIndex];
                const needsMap = row.primary_facility_name && !row.resolved_primary_facility_id && !override;
                const isPossibleMatch = row.dup_status === "possible_match";

                return (
                  <TableRow key={row.rowIndex} className="text-xs align-top">
                    <TableCell className="py-2">
                      <Badge variant="outline" className={`text-xs ${sc.cls}`}>{sc.label}</Badge>
                    </TableCell>
                    <TableCell className="py-2 font-medium">
                      {row.first_name || <span className="text-red-500 italic">missing</span>}
                    </TableCell>
                    <TableCell className="py-2 font-medium">
                      {row.last_name || <span className="text-red-500 italic">missing</span>}
                    </TableCell>
                    <TableCell className="py-2">
                      {!row.primary_facility_name ? (
                        <span className="text-muted-foreground italic">Unassigned</span>
                      ) : row.resolved_primary_facility_id ? (
                        <span className="text-green-700">{row.primary_facility_name}</span>
                      ) : override === "skip" ? (
                        <span className="text-muted-foreground italic">Skipped</span>
                      ) : override ? (
                        <span className="text-blue-700">{facilityMap[override] || override}</span>
                      ) : (
                        <Select
                          value=""
                          onValueChange={(v) => setFacOverrides(p => ({ ...p, [row.rowIndex]: v }))}
                        >
                          <SelectTrigger className="h-7 text-xs border-amber-300 bg-amber-50 max-w-[190px]">
                            <SelectValue placeholder={`⚠ Map: ${row.primary_facility_name}`} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="skip" className="text-xs text-muted-foreground">(Skip facility for this row)</SelectItem>
                            {pickableFacilities(facilities).map(f => (
                              <SelectItem key={f.id} value={f.id} className="text-xs">{f.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                    <TableCell className="py-2 text-center text-muted-foreground">
                      {row.additional_facility_count > 0 ? row.additional_facility_count : "—"}
                    </TableCell>
                    <TableCell className="py-2">
                      {row.issues.length === 0 ? (
                        <span className="text-green-700">No issues</span>
                      ) : (
                        <ul className="space-y-0.5">
                          {row.issues.map((issue, ii) => (
                            <li key={ii} className={`flex items-start gap-1 ${issue.severity === "error" ? "text-red-600" : "text-amber-600"}`}>
                              <span className="shrink-0">{issue.severity === "error" ? "●" : "◐"}</span>
                              <span>{issue.message}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {isPossibleMatch && row.match_record && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-blue-600 hover:text-blue-700 mt-1"
                          onClick={() => setReviewRow(row)}
                        >
                          <Eye className="w-3 h-3 mr-1" />Review
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {filteredResults.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-muted-foreground text-xs">
                    No rows match the current filter.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="flex justify-between items-center">
        <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
        <div className="flex items-center gap-3">
          {blockingErrorCount > 0 && (
            <span className="text-xs text-red-600">
              {blockingErrorCount} row{blockingErrorCount !== 1 ? "s have" : " has"} errors. Fix in your CSV and re-upload.
            </span>
          )}
          <Button
            disabled={blockingErrorCount > 0}
            onClick={() => onValidated({ results, summary, batchId, facilityOverrides: facOverrides })}
          >
            Continue to Merge Preview <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        </div>
      </div>

      <ReviewDialog
        open={!!reviewRow}
        onClose={() => setReviewRow(null)}
        row={reviewRow}
        facilityMap={facilityMap}
      />
    </div>
  );
}

// ─── Step 4: Merge Preview ────────────────────────────────────────────────────

function Step4MergePreview({ validationData, onSkipToImport, onBack }) {
  const { summary = {} } = validationData || {};
  return (
    <div className="space-y-4">
      <Alert>
        <Info className="w-4 h-4" />
        <AlertDescription>
          <strong>Merge Preview</strong> — Full side-by-side merge controls for possible-match rows will be built in a future prompt.
          You may skip directly to the Import step.
        </AlertDescription>
      </Alert>
      <Card className="border-dashed">
        <CardContent className="py-16 text-center text-muted-foreground">
          <p className="text-sm">Merge controls coming in a future prompt.</p>
          {summary.possible_matches > 0 && (
            <p className="text-xs mt-1 text-amber-600">
              {summary.possible_matches} possible match{summary.possible_matches !== 1 ? "es" : ""} will be imported as new records.
            </p>
          )}
        </CardContent>
      </Card>
      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
        <Button onClick={onSkipToImport}>
          Skip to Import <ChevronRight className="w-4 h-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}

// ─── Step 5: Import & Summary ─────────────────────────────────────────────────

function Step5Import({ validationData, onBack, onReset }) {
  const navigate = useNavigate();
  const [phase, setPhase] = useState("confirm");
  const [importResult, setImportResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  const { results = [], summary = {}, batchId, facilityOverrides = {} } = validationData || {};

  const toCreate  = results.filter(r => r.status !== "error" && r.dup_status !== "duplicate" && !r.do_not_rehire_block).length;
  const toSkipDup = results.filter(r => r.dup_status === "duplicate" && !r.do_not_rehire_block).length;
  const toSkipErr = results.filter(r => r.status === "error").length;
  const toRejectRehire = results.filter(r => r.do_not_rehire_block).length;

  const runImport = async () => {
    setPhase("importing");
    setErrorMsg(null);
    try {
      // Belt-and-suspenders: never send DO-NOT-REHIRE-blocked rows to importStaff,
      // even though they are also flagged status='do_not_rehire'. The DB
      // reactivation trigger is the final backstop if a matched existing record
      // would be reactivated.
      const res = await base44.functions.invoke("importStaff", {
        validated_rows: results.filter(r => !r.do_not_rehire_block),
        facility_overrides: facilityOverrides,
        batch_id: batchId || null,
      });
      if (res.data?.error) throw new Error(res.data.error);
      setImportResult(res.data);
      setPhase("done");
    } catch (err) {
      setErrorMsg(err.message || "Import failed. Please try again.");
      setPhase("error");
    }
  };

  if (phase === "confirm") {
    return (
      <div className="space-y-4">
        <Alert>
          <ShieldCheck className="w-4 h-4" />
          <AlertDescription>
            Review the counts below before creating records. This cannot be undone.
          </AlertDescription>
        </Alert>
        <div className="border rounded-lg divide-y">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm font-medium">🟢 New records to create</span>
            <Badge variant="outline" className="bg-green-100 text-green-700 font-bold text-sm">{toCreate}</Badge>
          </div>
          {summary.possible_matches > 0 && (
            <div className="flex items-center justify-between px-4 py-3 bg-amber-50/60">
              <span className="text-sm text-amber-700">🟡 Possible matches (imported as new)</span>
              <Badge variant="outline" className="bg-amber-100 text-amber-700 font-bold text-sm">{summary.possible_matches}</Badge>
            </div>
          )}
          {toSkipDup > 0 && (
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-sm text-muted-foreground">🔴 Duplicates — will skip</span>
              <Badge variant="outline" className="bg-red-100 text-red-700 font-bold text-sm">{toSkipDup}</Badge>
            </div>
          )}
          {toSkipErr > 0 && (
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-sm text-muted-foreground">🔴 Rows with errors — will skip</span>
              <Badge variant="outline" className="bg-red-100 text-red-700 font-bold text-sm">{toSkipErr}</Badge>
            </div>
          )}
          {toRejectRehire > 0 && (
            <div className="flex items-center justify-between px-4 py-3 bg-red-50">
              <span className="text-sm font-medium text-red-700">🚫 DO NOT REHIRE — rejected (never reactivated)</span>
              <Badge variant="outline" className="bg-red-600 text-white font-bold text-sm">{toRejectRehire}</Badge>
            </div>
          )}
        </div>
        <div className="flex justify-between">
          <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
          <Button
            disabled={toCreate === 0}
            onClick={runImport}
            className="bg-green-600 hover:bg-green-700 text-white"
          >
            <Check className="w-4 h-4 mr-1.5" />
            Confirm &amp; Import {toCreate} Record{toCreate !== 1 ? "s" : ""}
          </Button>
        </div>
      </div>
    );
  }

  if (phase === "importing") {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-4">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-muted-foreground">Creating contractor records, encrypting TINs…</p>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="space-y-4">
        <Alert variant="destructive">
          <AlertCircle className="w-4 h-4" />
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
        <div className="flex justify-between">
          <Button variant="outline" onClick={onBack}><ChevronLeft className="w-4 h-4 mr-1" /> Back</Button>
          <Button onClick={runImport}>Retry Import</Button>
        </div>
      </div>
    );
  }

  // phase === "done"
  const r = importResult || {};
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-green-100 flex items-center justify-center shrink-0">
          <Check className="w-5 h-5 text-green-700" />
        </div>
        <div>
          <h3 className="font-semibold text-green-800">Import complete</h3>
          <p className="text-sm text-muted-foreground">
            {r.created} contractor record{r.created !== 1 ? "s" : ""} added to the CRM.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
        <SummaryTile count={r.created}           label="Created"        color="green" />
        <SummaryTile count={r.skipped_duplicate} label="Skipped (dup)"  color="red"   />
        <SummaryTile count={r.skipped_error}     label="Skipped (err)"  color="red"   />
        <SummaryTile count={r.unassigned}        label="Needs Facility" color="amber" note="(flagged)" />
      </div>

      {r.errors?.length > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="w-4 h-4" />
          <AlertDescription>
            <strong>{r.errors.length} row{r.errors.length !== 1 ? "s" : ""} failed:</strong>
            <ul className="mt-1 space-y-0.5 text-xs">
              {r.errors.map((e, i) => (
                <li key={i}>Row {e.rowIndex + 1} — {e.name}: {e.error}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap gap-3">
        <Button onClick={() => navigate("/staff")}>
          <Users className="w-4 h-4 mr-1.5" /> View Staff Directory
        </Button>
        {r.unassigned > 0 && (
          <Button variant="outline" onClick={() => navigate("/staff?unassigned=true")}>
            Assign {r.unassigned} Unassigned
          </Button>
        )}
        <Button variant="outline" onClick={onReset}>
          <Upload className="w-4 h-4 mr-1.5" /> Start New Import
        </Button>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function StaffImport() {
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState(null);
  const [validationData, setValidationData] = useState(null);

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const handleParsed    = (data) => { setParsed(data);           setStep(2); };
  const handleMapped    = (map)  => { setMapping(map);           setStep(3); };
  const handleValidated = (data) => { setValidationData(data);   setStep(4); };
  const handleReset     = ()     => { setParsed(null); setMapping(null); setValidationData(null); setStep(1); };

  return (
    <div>
      <PageHeader title="Staff Import Wizard" description="Import contractor/staff records from a CSV file">
        <Button variant="outline" onClick={() => navigate("/staff")}>Back to Staff Directory</Button>
      </PageHeader>

      <Card className="max-w-5xl">
        <CardHeader>
          <StepperHeader currentStep={step} />
        </CardHeader>
        <CardContent>
          {step === 1 && <Step1Upload onParsed={handleParsed} />}
          {step === 2 && parsed && (
            <Step2MapFields parsed={parsed} onMapped={handleMapped} onBack={() => setStep(1)} />
          )}
          {step === 3 && parsed && mapping && (
            <Step3Validate
              parsed={parsed}
              mapping={mapping}
              facilities={facilities}
              onValidated={handleValidated}
              onBack={() => setStep(2)}
            />
          )}
          {step === 4 && (
            <Step4MergePreview
              validationData={validationData}
              onSkipToImport={() => setStep(5)}
              onBack={() => setStep(3)}
            />
          )}
          {step === 5 && validationData && (
            <Step5Import
              validationData={validationData}
              onBack={() => setStep(4)}
              onReset={handleReset}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
