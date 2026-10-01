import { listAll } from "@/lib/paginatedFetch";
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { AlertCircle, Download, Upload } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import {
  findAlias,
  CANONICAL_TO_BILLING_TYPE,
  PAYER_TYPE_TO_CANONICAL,
} from "@/lib/billingProfileDefaults";

// Valid billing_type values — mirrors the DB CHECK constraint
// billing_profile_billing_type_check. Used to validate any explicit CSV
// override. A value outside this set rejects the row (no silent fallback).
const VALID_BILLING_TYPES = ["recuperative", "long_term", "private_pay", "supplemental", "other"];

const TEMPLATE_CSV = `resident_name,payer_name,payer_type,rate_type,rate_amount,start_date,billing_type,is_primary,llc_id,llc_license
John Smith,MasterCare,MasterCare_Recuperative,daily,150,2026-03-26,recuperative,true,llc_001,CA123456
John Smith,MediCal,MediCal,monthly,3000,2026-03-26,long_term,false,,
Jane Doe,Kaiser,Kaiser,daily,175,2026-03-26,long_term,true,,`;

function parseCSV(text) {
  const lines = text.trim().split("\n");
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const values = [];
    let cur = "", inQuote = false;
    for (const ch of line) {
      if (ch === '"') inQuote = !inQuote;
      else if (ch === ',' && !inQuote) { values.push(cur); cur = ""; }
      else cur += ch;
    }
    values.push(cur);
    const obj = {};
    headers.forEach((h, i) => {
      const val = values[i]?.trim() ?? "";
      obj[h] = val;
    });
    return obj;
  });
}

export default function BillingProfileImport() {
  const { toast } = useToast();
  const [csvText, setCsvText] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null);

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => setCsvText(evt.target.result);
    reader.readAsText(file);
  };

  const downloadTemplate = () => {
    const blob = new Blob([TEMPLATE_CSV], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "billing_profile_template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    if (!csvText.trim()) {
      toast({ title: "Error", description: "Please enter or upload CSV data", variant: "destructive" });
      return;
    }

    setLoading(true);
    try {
      const rows = parseCSV(csvText);
      if (rows.length === 0) {
        toast({ title: "Error", description: "No data rows found in CSV", variant: "destructive" });
        setLoading(false);
        return;
      }

      // Fetch active payer aliases — billing_type is derived from the matched
      // alias (same source of truth as ActivationWizard / BillingProfileSection /
      // ChangePayerDialog), never silently defaulted.
      const aliases = await base44.entities.PayerAlias.filter({ active: true });

      // Fetch all residents
      const residents = await listAll("Resident", "");
      const residentMap = {};
      const matchKeyMap = {};
      
      residents.forEach(r => {
        // Support both old name-based lookup and new match-key-based lookup
        const fullName = `${r.first_name}${r.middle_name ? ' ' + r.middle_name : ''} ${r.last_name}`.trim();
        residentMap[fullName.toLowerCase()] = r;
        
        // Also map by match key for duplicate prevention
        if (r.resident_match_key) {
          matchKeyMap[r.resident_match_key] = r;
        }
      });

      const results = {
        success: [],
        errors: [],
      };

      // Process each row
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const residentName = row.resident_name?.trim();

        if (!residentName) {
          results.errors.push({ row: i + 2, error: "Missing resident_name" });
          continue;
        }

        const resident = residentMap[residentName.toLowerCase()];
        if (!resident) {
          results.errors.push({ row: i + 2, error: `Resident "${residentName}" not found` });
          continue;
        }

        // ─── billing_type DERIVATION (no silent fallback) ──────────────────
        // Resolve the PayerAlias and derive billing_type from it. A blank cell
        // bypassing Day-90 auto-stop (the Dennis Scollard production incident)
        // is no longer possible: a row that cannot produce a valid, alias-backed
        // billing_type is REJECTED rather than written as "other".
        const alias = findAlias(row.payer_name, aliases, row.payer_type);
        const derivedBillingType = alias ? CANONICAL_TO_BILLING_TYPE[alias.canonical] : undefined;
        const csvBillingType = row.billing_type?.trim();

        let billingType;
        if (csvBillingType) {
          // CSV value is override-only and must be valid.
          if (!VALID_BILLING_TYPES.includes(csvBillingType)) {
            results.errors.push({
              row: i + 2,
              error: `CSV billing_type "${csvBillingType}" is not valid (allowed: ${VALID_BILLING_TYPES.join(", ")}). Remove the billing_type column to auto-derive from the payer, or correct the value.`,
            });
            continue;
          }
          // Hard-reject when an explicit (valid) override conflicts with the
          // alias-derived value — do NOT honor conflicting overrides.
          if (derivedBillingType && csvBillingType !== derivedBillingType) {
            results.errors.push({
              row: i + 2,
              error: `CSV billing_type "${csvBillingType}" conflicts with payer_alias-derived value "${derivedBillingType}" for payer "${row.payer_name || row.payer_type}". Remove the billing_type column to auto-derive from the payer, or correct the value.`,
            });
            continue;
          }
          billingType = csvBillingType;
        } else if (derivedBillingType) {
          billingType = derivedBillingType;
        } else {
          // No valid CSV override and no resolvable alias ⇒ cannot derive.
          results.errors.push({
            row: i + 2,
            error: `Could not resolve a PayerAlias from payer_name="${row.payer_name || ""}"/payer_type="${row.payer_type || ""}", and no valid billing_type was provided. billing_type cannot be derived — add a matching active PayerAlias or supply a valid billing_type (${VALID_BILLING_TYPES.join(", ")}).`,
          });
          continue;
        }

        try {
          const profileData = {
            resident_id: resident.id,
            payer_name: row.payer_name || "Unknown",
            payer_type: row.payer_type || "Other",
            // Blank cell ⇒ "monthly" (safe default). "daily" 31x-overbills any
            // monthly payer imported without an explicit rate_type cell.
            rate_type: row.rate_type || "monthly",
            rate_amount: parseFloat(row.rate_amount) || 0,
            // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
            start_date: row.start_date || new Date().toISOString().split('T')[0],
            status: "active",
            billing_type: billingType,
          };

          // Link the resolved alias so the profile is consistent with the other
          // write paths and visible to auto-stop / hold automations.
          if (alias) profileData.payer_alias_id = alias.id;
          if (row.is_primary?.toLowerCase() === "true") profileData.is_primary = true;
          if (row.llc_id) profileData.llc_id = row.llc_id;
          if (row.llc_license) profileData.llc_license = row.llc_license;

          // Bed-lease residents: the Private Pay portion is collected by the
          // leasing home, not SSC. Even though the bulk-import path does not set
          // recurring explicitly today, pin it off and clear next_invoice_date
          // for this case so a future edit to the template can't silently start
          // billing. The DB trigger enforces the same rule server-side.
          if (resident.placement_type === "bed_lease" && billingType === "private_pay") {
            profileData.recurring_enabled = false;
            profileData.next_invoice_date = null;
          }

          await base44.entities.BillingProfile.create(profileData);
          results.success.push({ row: i + 2, resident: residentName, payer: row.payer_name });
        } catch (err) {
          results.errors.push({ row: i + 2, error: err.message });
        }
      }

      setResults(results);
      toast({
        title: "Import Complete",
        description: `${results.success.length} profiles created, ${results.errors.length} errors`,
        variant: results.errors.length > 0 ? "default" : "default",
      });
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  };

  return (
    <div className="max-w-3xl mx-auto py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Billing Profile Import</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Batch import billing profiles and link them to existing residents. Supports multiple profiles per resident.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">1. Download Template</CardTitle>
        </CardHeader>
        <CardContent>
          <Button onClick={downloadTemplate} variant="outline" size="sm">
            <Download className="w-4 h-4 mr-2" />
            Download CSV Template
          </Button>

          <Alert className="mt-4">
            <AlertCircle className="w-4 h-4" />
            <AlertDescription className="text-xs space-y-2">
              <div>
                <span className="font-semibold">billing_type</span> is normally{" "}
                <span className="font-semibold">auto-derived from the payer</span>.
                Leave the <code>billing_type</code> column blank and it will be
                resolved from the matched PayerAlias. If you do supply a value it
                must be one of:{" "}
                {VALID_BILLING_TYPES.map((t, i) => (
                  <span key={t}>
                    <code>{t}</code>{i < VALID_BILLING_TYPES.length - 1 ? ", " : ""}
                  </span>
                ))}
                . An invalid value, or a value that conflicts with the payer's
                derived billing_type, will reject that row.
              </div>
              <div>
                <span className="font-semibold">payer_type</span> values that
                resolve directly to a payer:{" "}
                {Object.keys(PAYER_TYPE_TO_CANONICAL).map((t, i, arr) => (
                  <span key={t}>
                    <code>{t}</code>{i < arr.length - 1 ? ", " : ""}
                  </span>
                ))}
                . Other payers are matched by <code>payer_name</code>. A row whose
                payer cannot be matched is rejected.
              </div>
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">2. Upload or Paste CSV</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="csv-file">Upload CSV File</Label>
            <Input
              id="csv-file"
              type="file"
              accept=".csv"
              onChange={handleFileUpload}
              className="mt-1"
            />
          </div>
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-border" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-background px-2 text-muted-foreground">Or paste below</span>
            </div>
          </div>
          <div>
            <Label htmlFor="csv-text">CSV Content</Label>
            <Textarea
              id="csv-text"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="Paste CSV here..."
              className="font-mono text-xs mt-1 h-32"
            />
          </div>
        </CardContent>
      </Card>

      <Button onClick={handleImport} disabled={loading || !csvText.trim()} className="w-full">
        {loading ? "Importing..." : "Import Billing Profiles"}
      </Button>

      {results && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Import Results</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-green-50 rounded-lg p-4">
                <div className="text-2xl font-bold text-green-700">{results.success.length}</div>
                <div className="text-sm text-green-600">Profiles Created</div>
              </div>
              <div className="bg-red-50 rounded-lg p-4">
                <div className="text-2xl font-bold text-red-700">{results.errors.length}</div>
                <div className="text-sm text-red-600">Errors</div>
              </div>
            </div>

            {results.success.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2">✓ Successfully Created</p>
                <div className="space-y-1 text-sm">
                  {results.success.map((item, i) => (
                    <div key={i} className="text-muted-foreground">
                      Row {item.row}: {item.resident} → {item.payer}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {results.errors.length > 0 && (
              <div>
                <p className="text-sm font-semibold mb-2">✗ Errors</p>
                <div className="space-y-2">
                  {results.errors.map((item, i) => (
                    <Alert key={i} variant="destructive" className="py-2">
                      <AlertCircle className="w-4 h-4" />
                      <AlertDescription className="text-sm">
                        Row {item.row}: {item.error}
                      </AlertDescription>
                    </Alert>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}