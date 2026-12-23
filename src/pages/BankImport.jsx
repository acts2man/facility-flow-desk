// CSV import wizard for /bank-import. Routes every parsed row through
// importBankTransaction so the dedup, sign convention, llc_id resolution,
// and best-effort autoCodeTransaction are identical to every other
// ingestion path. Per-account column mappings are persisted to
// BankAccount.import_mapping_template.
//
// Role gate: App Manager OR Accounting Manager (matches the existing
// /expense-coding access pattern via FunctionalAssignment.assigned_role).
// Pattern mirrors src/components/PayrollAccessGuard.jsx.

import { filterAll } from "@/lib/paginatedFetch";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Upload, ArrowLeft, ArrowRight, CheckCircle2, AlertTriangle,
  FileText, RotateCcw, Loader2, AlertCircle,
} from "lucide-react";

import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/components/ui/use-toast";

import {
  parseCsvFile,
  autoDetectTemplate,
  normalizeRow,
  buildDedupMap,
  assignOccurrenceOrdinals,
  fingerprintCounts,
  DATE_FORMAT_CHOICES,
} from "@/lib/csvImport";
import { handleImportedTransactionForReceipt, tallyReceiptResult, describeReceiptRun } from "@/lib/cardReceiptMatch";
import { dragHasFiles, pickDroppedCsv } from "@/lib/csvFileDrop";
import { describeApplyResult } from "@/lib/vendorRules";
import {
  idsForImportBatches,
  applyVendorRulesChunked,
  runPayeeAutoMatchChunked,
  describePayeeRun,
} from "@/lib/postImportMatching";
import PayeeAutoMatchRerunCard from "@/components/finance/PayeeAutoMatchRerunCard";
import ManualBankTransactionDialog from "@/components/finance/ManualBankTransactionDialog";
import { Plus } from "lucide-react";

// Bank import is a finance-data operation. Tighter than /expense-coding:
// excludes compliance_manager (audit-only role; reads but doesn't enter data)
// and it_department (fixes the tool, doesn't operate it). Source of truth for
// this list is BANK_IMPORT_ROLES in src/lib/permissions.js — keep them in sync.
// Decision documented in PR #31 follow-up.
const ALLOWED_ROLES = new Set([
  "app_manager",
  "executive_director",
  "accounting_manager",
  "resident_services_coordinator",
]);

const BLANK_MAPPING = {
  header_row: 1,
  columns: {
    transaction_date: "",
    description: "",
    amount: "",
    vendor_name: "",
    external_id: "",
    check_number: "",
  },
  date_format: "M/d/yyyy",
  amount_sign_convention: "signed",
  type_column: null,
  debit_credit_values: null,
  status_column: null,
  skip_status_values: [],
};

function fmtMoney(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function BankImportPage() {
  const { toast } = useToast();
  const qc = useQueryClient();

  // ── Role gate ──────────────────────────────────────────────────────────
  const { data: gate, isLoading: gateLoading } = useQuery({
    queryKey: ["my-functional-role"],
    queryFn: async () => {
      const me = await base44.auth.me();
      if (!me?.email) return { role: null, email: null };
      const a = await base44.entities.FunctionalAssignment.filter({ user_email: me.email });
      return { role: a?.[0]?.assigned_role || null, email: me.email };
    },
  });
  const authorized = gate?.role && ALLOWED_ROLES.has(gate.role);

  // ── Wizard state ───────────────────────────────────────────────────────
  // Steps: 1=Account → 2=Upload → 3=Map → 4=Preview → 5=Result
  const [step, setStep] = useState(1);
  const [bankAccountId, setBankAccountId] = useState("");
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [rawRows, setRawRows] = useState([]);
  const [mapping, setMapping] = useState(BLANK_MAPPING);
  const [parseError, setParseError] = useState(null);
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState(null);
  const [manualEntryOpen, setManualEntryOpen] = useState(false);
  // Amendment 1a: operator override for the already-present rows. Default OFF
  // (skip). When ON, the flagged rows are imported too — with import_seq bumped
  // past the copies already stored so each lands as a genuinely new occurrence.
  // Genuine same-day/same-amount duplicates DO exist in this data, so the
  // operator must be able to say "no, that one really is missing — import it".
  const [importAnyway, setImportAnyway] = useState(false);
  const fileRef = useRef(null);

  // ── BankAccount list (for step 1) ──────────────────────────────────────
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts-active"],
    queryFn: () => base44.entities.BankAccount.filter({ active: true }),
    enabled: !!authorized,
  });
  const selectedBankAccount = bankAccounts.find(b => b.id === bankAccountId) || null;

  // ── Dedup pre-check (loads on step 4) ─────────────────────────────────
  const normalized = useMemo(
    () => rawRows.map(r => normalizeRow(r, mapping)),
    [rawRows, mapping]
  );

  const dateRange = useMemo(() => {
    const dates = normalized.filter(r => r.ok).map(r => r.row.transaction_date);
    if (!dates.length) return null;
    dates.sort();
    return { start: dates[0], end: dates[dates.length - 1] };
  }, [normalized]);

  const { data: existingForDedup = [] } = useQuery({
    queryKey: ["bank-transactions", "import-existing", bankAccountId, dateRange?.start, dateRange?.end],
    queryFn: async () => {
      if (!bankAccountId || !dateRange) return [];
      // Only this account's rows inside the file's date range, filtered in
      // the database. buildDedupMap keys on transaction_date + amount, so a
      // row outside [start, end] can never match an incoming row — reading
      // the account's whole history (1,600+ rows on the largest) added
      // nothing but load.
      return filterAll(
        "BankTransaction",
        { bank_account_id: bankAccountId, transaction_date: { $gte: dateRange.start, $lte: dateRange.end } },
        "",
      );
    },
    enabled: step === 4 && !!bankAccountId && !!dateRange,
  });

  const dedupMap = useMemo(
    () => buildDedupMap(existingForDedup, normalized),
    [existingForDedup, normalized]
  );

  // Per-fingerprint occurrence ordinal (import_seq), computed across the whole
  // file so legitimate same-date/same-amount/same-description rows each carry a
  // distinct seq. Sent per row so the server's import_seq-in-key dedup keeps
  // them while still catching accidental (overlapping) re-imports.
  const ordinalMap = useMemo(
    () => assignOccurrenceOrdinals(normalized),
    [normalized]
  );

  // Alternate ordinals for the "Import anyway" path: seeded with how many copies
  // already exist per fingerprint, so a forced row's import_seq starts one past
  // them and the server accepts it as a new occurrence instead of deduping it.
  const anywayOrdinalMap = useMemo(
    () => assignOccurrenceOrdinals(normalized, fingerprintCounts(existingForDedup)),
    [normalized, existingForDedup]
  );

  // The already-present rows, listed in full (not just within the 25-row sample)
  // so the operator can see exactly what is being skipped — never a silent drop.
  const alreadyPresentRows = useMemo(
    () => Array.from(dedupMap.keys())
      .map((idx) => ({ idx, r: normalized[idx] }))
      .filter(({ r }) => r?.ok)
      .sort((a, b) => a.idx - b.idx),
    [dedupMap, normalized]
  );

  // ── Step transitions ───────────────────────────────────────────────────
  function reset() {
    setStep(1);
    setBankAccountId("");
    setFile(null);
    setHeaders([]);
    setRawRows([]);
    setMapping(BLANK_MAPPING);
    setParseError(null);
    setResult(null);
    setImportAnyway(false);
  }

  async function handleFileChosen(f) {
    setParseError(null);
    setFile(f);
    try {
      const { headers: hh, rows } = await parseCsvFile(f);
      setHeaders(hh);
      setRawRows(rows);
      // Auto-select template based on the BankAccount's bank_name + headers.
      const auto = autoDetectTemplate(hh, selectedBankAccount?.bank_name);
      // Prefer a previously-saved mapping if present and shape-compatible.
      const saved = selectedBankAccount?.import_mapping_template;
      if (saved && saved.columns && hh.includes(saved.columns.transaction_date)) {
        setMapping({
          ...BLANK_MAPPING,
          ...saved,
          columns: { ...BLANK_MAPPING.columns, ...(saved.columns || {}) },
        });
      } else if (auto) {
        setMapping({ ...BLANK_MAPPING, ...auto.template });
      } else {
        setMapping(BLANK_MAPPING);
      }
      setStep(3);
    } catch (err) {
      setParseError(err.message || "Failed to parse CSV");
    }
  }

  async function commitImport() {
    if (committing) return;
    setCommitting(true);

    // Default: skip rows that already look present. With "Import anyway" on, the
    // flagged rows are included too (their import_seq is bumped below).
    const eligible = normalized
      .map((r, idx) => ({ r, idx }))
      .filter(({ r, idx }) => r.ok && (importAnyway || !dedupMap.has(idx)));

    let createdCount = 0;
    // import_batch_id of every row this run created (one per row — see
    // postImportMatching.idsForImportBatches). Drives the post-import steps.
    const importedBatchIds = [];
    const skipped = []; // { reason }
    // When forcing the flagged rows through, they are being imported, not
    // deduped — so they don't count as "already in CRM" on the result screen.
    const dedupedCount = importAnyway ? 0 : Array.from(dedupMap.values()).length;
    const errors = []; // { rowIndex, error }
    // Card receipt requests opened by this run (src/lib/cardReceiptMatch.js).
    const receiptRun = { requested: 0, emailed: 0, noContact: 0, recurringBills: 0, unmatchedCards: new Set(), failed: 0 };

    // Track skipped (status filter, invalid rows)
    normalized.forEach((r, i) => {
      if (!r.ok) skipped.push({ rowIndex: i, reason: r.reason });
    });

    for (const { r, idx } of eligible) {
      try {
        const res = await base44.functions.invoke("importBankTransaction", {
          bank_account_id: bankAccountId,
          transaction_date: r.row.transaction_date,
          amount: r.row.amount,
          description: r.row.description,
          vendor_name: r.row.vendor_name,
          external_id: r.row.external_id,
          check_number: r.row.check_number,
          // Flagged rows forced through with "Import anyway" use the bumped
          // ordinal so they don't collide with the copies already stored.
          import_seq: (importAnyway && dedupMap.has(idx)
            ? anywayOrdinalMap.get(idx)
            : ordinalMap.get(idx)) ?? 0,
        });
        const data = res?.data ?? res;
        if (!data?.success) {
          errors.push({ rowIndex: idx, error: data?.error || "Unknown error" });
        } else if (data.duplicate) {
          // Server-side dedup caught one we missed client-side.
          skipped.push({ rowIndex: idx, reason: "server_dedup" });
        } else {
          createdCount += 1;
          if (data.import_batch_id) importedBatchIds.push(data.import_batch_id);
          // Card-charge -> receipt-request loop. Best-effort; never blocks import.
          const rr = await handleImportedTransactionForReceipt({
            import_batch_id: data.import_batch_id,
            bank_account_id: bankAccountId,
            transaction_date: r.row.transaction_date,
            amount: r.row.amount,
            description: r.row.description,
            external_id: r.row.external_id,
          });
          tallyReceiptResult(receiptRun, rr);
        }
      } catch (err) {
        errors.push({ rowIndex: idx, error: err?.message || "Network error" });
      }
    }

    // Post-import matching, run ONLY on the rows this import created and in
    // chunks of 100 (src/lib/postImportMatching.js). Both steps used to be
    // called with no ids, which makes each RPC sweep the WHOLE pending queue
    // in one request: after the October bulk imports that was 2,693 rows for
    // the payee engine (~8 ms each), past the 8 s statement timeout, so a
    // 486-row Love and Serenity import got "Payee auto-match could not run:
    // canceling statement due to statement timeout" and nothing was matched.
    // Older stranded rows are no longer swept here; use "Re-run payee
    // auto-match" (PayeeAutoMatchRerunCard) for one LLC instead.
    //
    // Best-effort: a failure here must never make a successful import look
    // failed. The counts (or the failure) are surfaced in the result screen.
    let importedIds = [];
    let idLookupError = null;
    if (createdCount > 0) {
      try {
        importedIds = await idsForImportBatches(importedBatchIds);
      } catch (err) {
        idLookupError = err?.message || "Unknown error";
      }
    }

    // Vendor rules on the new rows: stamps the vendor and, when the LLC
    // resolves to exactly one active facility, codes the row outright.
    let ruleApply = null;
    let ruleApplyError = idLookupError ? `could not find the imported rows (${idLookupError})` : null;
    if (importedIds.length > 0) {
      ruleApply = await applyVendorRulesChunked(importedIds);
      if (ruleApply.chunkErrors.length) {
        ruleApplyError = `${ruleApply.chunkErrors.length} of ${ruleApply.chunks} batches failed: ${ruleApply.chunkErrors[0].error}`;
      }
    }

    // Shared payee-matching engine (check # -> check_register, ACH tail ->
    // vendor.ach_account_last4) — the SAME engine Expense Coding's
    // suggestion-on-open calls (find_payee_matches, via run_payee_auto_match /
    // get_payee_match_suggestion — see
    // supabase/migrations/20260911073933_shared_payee_matching_engine.sql).
    // Bulk-applies CONFIDENT matches only; ambiguous rows are left for review.
    let payeeMatchApply = null;
    let payeeMatchApplyError = idLookupError ? `could not find the imported rows (${idLookupError})` : null;
    if (importedIds.length > 0) {
      payeeMatchApply = await runPayeeAutoMatchChunked(importedIds);
      if (payeeMatchApply.chunkErrors.length) {
        payeeMatchApplyError = `${payeeMatchApply.chunkErrors.length} of ${payeeMatchApply.chunks} batches failed: ${payeeMatchApply.chunkErrors[0].error}`;
      }
    }

    // Persist mapping memory back to BankAccount on first successful commit.
    if (createdCount > 0 && selectedBankAccount) {
      try {
        await base44.entities.BankAccount.update(bankAccountId, {
          import_mapping_template: { ...mapping, saved_at: new Date().toISOString() },
        });
      } catch {
        // Non-fatal — just don't save the mapping. Show a warning toast.
        toast({
          title: "Mapping not saved",
          description: "Import succeeded, but could not persist column mapping to this account.",
          variant: "destructive",
        });
      }
    }

    setResult({
      createdCount,
      dedupedCount,
      skippedCount: skipped.length,
      errorCount: errors.length,
      skipped,
      errors,
      eligibleCount: eligible.length,
      ruleApply,
      ruleApplyError,
      payeeMatchApply,
      payeeMatchApplyError,
      receiptRun: { ...receiptRun, unmatchedCards: [...receiptRun.unmatchedCards].sort() },
    });
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    // Auto-coding writes allocations and flips statuses — refresh those views too.
    qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
    // Confident payee-engine matches also touch the check register.
    qc.invalidateQueries({ queryKey: ["check-register-all"] });

    // e.g. "412 imported — 87 vendors matched, 12 fully coded, 75 need a home"
    if (createdCount > 0) {
      const payeeMatchNote = payeeMatchApplyError
        ? ` Payee auto-match did not fully run: ${payeeMatchApplyError}.`
        : payeeMatchApply?.committed?.length
          ? ` ${payeeMatchApply.committed.length} payee${payeeMatchApply.committed.length === 1 ? "" : "s"} auto-matched by check#/ACH tail.`
          : "";
      toast({
        title: `${createdCount} imported`,
        description: [
          ruleApply
            ? describeApplyResult(ruleApply)
            : ruleApplyError
              ? `Vendor rules could not be applied: ${ruleApplyError}`
              : "",
          payeeMatchNote,
        ].filter(Boolean).join(" ") || undefined,
        variant: (ruleApplyError || payeeMatchApplyError) ? "destructive" : undefined,
      });
    }

    setCommitting(false);
    setStep(5);
  }

  // ── Render gates ───────────────────────────────────────────────────────
  if (gateLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!authorized) {
    return (
      <div>
        <PageHeader title="Import Bank Transactions" description="" />
        <Card className="max-w-lg mx-auto mt-12">
          <CardContent className="pt-6">
            <div className="flex flex-col items-center text-center">
              <AlertCircle className="w-10 h-10 text-destructive mb-4" />
              <h2 className="text-base font-semibold mb-1">Access Denied</h2>
              <p className="text-sm text-muted-foreground">
                Only App Manager or Accountant roles can import bank transactions.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Import Bank Transactions"
        description="Upload a CSV from Wells Fargo or Chase. Each row routes through the unified import pipeline."
      >
        <Button variant="outline" onClick={() => setManualEntryOpen(true)} className="gap-1.5">
          <Plus className="w-4 h-4" /> Add single transaction
        </Button>
      </PageHeader>

      <Stepper step={step} />

      {step === 1 && (
        <StepBankAccount
          bankAccounts={bankAccounts}
          bankAccountId={bankAccountId}
          setBankAccountId={setBankAccountId}
          onNext={() => setStep(2)}
        />
      )}
      {step === 1 && (
        // Lets a timed-out post-import auto-match be re-run with no re-import.
        <PayeeAutoMatchRerunCard defaultLlcId={selectedBankAccount?.llc_id || ""} />
      )}

      {step === 2 && (
        <StepUpload
          bankAccount={selectedBankAccount}
          file={file}
          parseError={parseError}
          fileRef={fileRef}
          onChoose={handleFileChosen}
          onBack={() => setStep(1)}
        />
      )}

      {step === 3 && (
        <StepMapping
          bankAccount={selectedBankAccount}
          headers={headers}
          mapping={mapping}
          setMapping={setMapping}
          rowsCount={rawRows.length}
          onBack={() => setStep(2)}
          onNext={() => setStep(4)}
        />
      )}

      {step === 4 && (
        <StepPreview
          mapping={mapping}
          rawRows={rawRows}
          normalized={normalized}
          dedupMap={dedupMap}
          alreadyPresentRows={alreadyPresentRows}
          importAnyway={importAnyway}
          setImportAnyway={setImportAnyway}
          committing={committing}
          onBack={() => setStep(3)}
          onCommit={commitImport}
        />
      )}

      {step === 5 && (
        <StepResult
          result={result}
          bankAccount={selectedBankAccount}
          rawRows={rawRows}
          onAnotherFile={() => {
            setFile(null);
            setHeaders([]);
            setRawRows([]);
            setResult(null);
            setImportAnyway(false);
            setStep(2);
          }}
          onReset={reset}
        />
      )}

      <ManualBankTransactionDialog
        open={manualEntryOpen}
        onOpenChange={setManualEntryOpen}
      />
    </div>
  );
}

// ─── Step components ──────────────────────────────────────────────────────

function Stepper({ step }) {
  const labels = ["Account", "Upload", "Map", "Preview", "Result"];
  return (
    <div className="flex items-center gap-2 mb-6 text-xs max-md:flex-wrap max-md:gap-y-1">
      {labels.map((label, idx) => {
        const n = idx + 1;
        const active = n === step;
        const done = n < step;
        return (
          <React.Fragment key={label}>
            <div className={`flex items-center gap-1.5 ${active ? "font-semibold text-foreground" : done ? "text-muted-foreground" : "text-muted-foreground/50"}`}>
              <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${active ? "bg-primary text-primary-foreground" : done ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"}`}>
                {done ? <CheckCircle2 className="w-3 h-3" /> : n}
              </div>
              {label}
            </div>
            {n < labels.length && <span className="text-muted-foreground/30">›</span>}
          </React.Fragment>
        );
      })}
    </div>
  );
}

function StepBankAccount({ bankAccounts, bankAccountId, setBankAccountId, onNext }) {
  const sorted = [...bankAccounts].sort((a, b) => (a.account_name || "").localeCompare(b.account_name || ""));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">1. Choose bank account</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          The CSV must belong to the bank account selected here. The transaction's LLC will be inherited from this account.
        </p>
        <div>
          <Label>Bank account</Label>
          <Select value={bankAccountId} onValueChange={setBankAccountId}>
            <SelectTrigger className="mt-1.5">
              <SelectValue placeholder="Pick an account…" />
            </SelectTrigger>
            <SelectContent>
              {sorted.map(b => (
                <SelectItem key={b.id} value={b.id}>
                  {b.account_name} — {b.bank_name} • ····{b.last_four || "????"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex justify-end">
          <Button disabled={!bankAccountId} onClick={onNext} className="gap-1.5">
            Next <ArrowRight className="w-4 h-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function StepUpload({ bankAccount, file, parseError, fileRef, onChoose, onBack }) {
  // Drag-and-drop. A dropped .csv goes to the same onChoose the file picker
  // calls (handleFileChosen: same parsing, same mapping auto-detect, same
  // advance to step 3). Nothing else is done with it here.
  const zoneRef = useRef(null);
  const dragDepth = useRef(0); // dragenter/leave also fire for child elements
  const [dragActive, setDragActive] = useState(false);
  const [dropError, setDropError] = useState(null);

  function choose(f) {
    setDropError(null);
    onChoose(f);
  }

  // While this step is on screen, a file released anywhere on the page outside
  // the box must not make the browser open or download it. Only file drags
  // are touched; text/link drags elsewhere keep their normal behaviour.
  useEffect(() => {
    function onWindowDragOver(e) {
      if (!dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      if (!zoneRef.current?.contains(e.target)) e.dataTransfer.dropEffect = "none";
    }
    function onWindowDrop(e) {
      if (!dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragActive(false);
    }
    function onWindowDragEnd() {
      dragDepth.current = 0;
      setDragActive(false);
    }
    window.addEventListener("dragover", onWindowDragOver);
    window.addEventListener("drop", onWindowDrop);
    window.addEventListener("dragend", onWindowDragEnd);
    return () => {
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("drop", onWindowDrop);
      window.removeEventListener("dragend", onWindowDragEnd);
    };
  }, []);

  function onDragEnter(e) {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }
  function onDragOver(e) {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault(); // required, or the browser will not allow the drop
    e.dataTransfer.dropEffect = "copy";
    if (!dragActive) setDragActive(true);
  }
  function onDragLeave(e) {
    if (!dragHasFiles(e.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }
  function onDrop(e) {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const picked = pickDroppedCsv(e.dataTransfer.files);
    if (picked.error) {
      setDropError(picked.error);
      return;
    }
    choose(picked.file);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">2. Upload CSV</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Importing into <strong>{bankAccount?.account_name}</strong> ({bankAccount?.bank_name}). CSV only at launch — OFX/QFX will come later.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={e => {
            const f = e.target.files?.[0];
            if (f) choose(f);
          }}
        />
        <div
          ref={zoneRef}
          data-testid="csv-drop-zone"
          data-drag-active={dragActive ? "true" : "false"}
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={`border-2 border-dashed rounded-lg p-8 flex flex-col items-center text-center transition-colors ${
            dragActive ? "border-blue-500 bg-blue-50 ring-2 ring-blue-200" : "border-muted-foreground/30"
          }`}
        >
          <Upload className={`w-8 h-8 mb-2 ${dragActive ? "text-blue-600" : "text-muted-foreground"}`} />
          <p className="text-sm text-muted-foreground mb-3">
            {dragActive
              ? "Release to upload the CSV"
              : file ? `Selected: ${file.name} (${Math.round(file.size / 1024)} KB)` : "Drop a CSV here or click to choose"}
          </p>
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            Choose file
          </Button>
        </div>
        {dropError && (
          <Alert variant="destructive">
            <AlertDescription>{dropError}</AlertDescription>
          </Alert>
        )}
        {parseError && (
          <Alert variant="destructive">
            <AlertDescription>{parseError}</AlertDescription>
          </Alert>
        )}
        <div className="flex justify-between">
          <Button variant="outline" onClick={onBack} className="gap-1.5">
            <ArrowLeft className="w-4 h-4" /> Back
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function StepMapping({ bankAccount, headers, mapping, setMapping, rowsCount, onBack, onNext }) {
  const setColumn = (field, value) => {
    setMapping(prev => ({ ...prev, columns: { ...prev.columns, [field]: value } }));
  };
  const setField = (field, value) => {
    setMapping(prev => ({ ...prev, [field]: value }));
  };
  const setSkipStatus = (csv) => {
    const arr = csv.split(",").map(s => s.trim()).filter(Boolean);
    setMapping(prev => ({ ...prev, skip_status_values: arr }));
  };

  const optionList = ["", ...headers];
  const required_ok = mapping.columns.transaction_date && mapping.columns.description && mapping.columns.amount;
  const sign = mapping.amount_sign_convention || "signed";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">3. Map columns</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          Detected {headers.length} column{headers.length === 1 ? "" : "s"} in {rowsCount} row{rowsCount === 1 ? "" : "s"}. Pick which CSV column maps to each field. Saved mapping will auto-populate next time you import for <strong>{bankAccount?.account_name}</strong>.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ColumnPicker label="Transaction date *" value={mapping.columns.transaction_date} options={optionList} onChange={v => setColumn("transaction_date", v)} />
          <ColumnPicker label="Description *" value={mapping.columns.description} options={optionList} onChange={v => setColumn("description", v)} />
          <ColumnPicker label="Amount *" value={mapping.columns.amount} options={optionList} onChange={v => setColumn("amount", v)} />
          <div>
            <Label>Date format</Label>
            <Select value={mapping.date_format} onValueChange={v => setField("date_format", v)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DATE_FORMAT_CHOICES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <ColumnPicker label="Vendor name (optional)" value={mapping.columns.vendor_name} options={optionList} onChange={v => setColumn("vendor_name", v || null)} />
          <ColumnPicker label="External id (optional)" value={mapping.columns.external_id} options={optionList} onChange={v => setColumn("external_id", v || null)} />
          <ColumnPicker label="Check # (optional)" value={mapping.columns.check_number} options={optionList} onChange={v => setColumn("check_number", v || null)} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t">
          <div>
            <Label>Amount sign convention</Label>
            <Select value={sign} onValueChange={v => setField("amount_sign_convention", v)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="signed">Signed (positive = inflow, negative = outflow)</SelectItem>
                <SelectItem value="abs_with_type">Absolute + Type column</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {sign === "abs_with_type" && (
            <>
              <ColumnPicker label="Type column" value={mapping.type_column || ""} options={optionList} onChange={v => setField("type_column", v || null)} />
              <div>
                <Label>Debit value (outflow)</Label>
                <Input className="mt-1" value={mapping.debit_credit_values?.debit || ""}
                  onChange={e => setField("debit_credit_values", { ...(mapping.debit_credit_values || {}), debit: e.target.value })} placeholder="e.g. DEBIT" />
              </div>
              <div>
                <Label>Credit value (inflow)</Label>
                <Input className="mt-1" value={mapping.debit_credit_values?.credit || ""}
                  onChange={e => setField("debit_credit_values", { ...(mapping.debit_credit_values || {}), credit: e.target.value })} placeholder="e.g. CREDIT" />
              </div>
            </>
          )}
          <ColumnPicker label="Status column (for skip filter)" value={mapping.status_column || ""} options={optionList} onChange={v => setField("status_column", v || null)} />
          <div>
            <Label>Skip rows where status is one of (comma-separated)</Label>
            <Input className="mt-1" value={(mapping.skip_status_values || []).join(", ")} onChange={e => setSkipStatus(e.target.value)} placeholder="Pending" />
            <p className="text-xs text-muted-foreground mt-1">Default: Pending rows are skipped (they may change before posting).</p>
          </div>
        </div>

        <div className="flex justify-between pt-2">
          <Button variant="outline" onClick={onBack} className="gap-1.5"><ArrowLeft className="w-4 h-4" /> Back</Button>
          <Button onClick={onNext} disabled={!required_ok} className="gap-1.5">
            Preview <ArrowRight className="w-4 h-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ColumnPicker({ label, value, options, onChange }) {
  return (
    <div>
      <Label>{label}</Label>
      <Select value={value || "__none__"} onValueChange={v => onChange(v === "__none__" ? "" : v)}>
        <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">— (none)</SelectItem>
          {options.filter(Boolean).map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function StepPreview({ mapping, rawRows, normalized, dedupMap, alreadyPresentRows, importAnyway, setImportAnyway, committing, onBack, onCommit }) {
  const okCount = normalized.filter(r => r.ok).length;
  const skipCount = normalized.length - okCount;
  const dupCount = dedupMap.size;
  // With the override on, the already-present rows are imported too.
  const eligible = importAnyway ? okCount : okCount - dupCount;
  const showSample = rawRows.slice(0, 25);
  const [showDupList, setShowDupList] = useState(false);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">4. Preview &amp; commit</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryStat label="Parsed rows" value={normalized.length} />
          <SummaryStat label="Will import" value={eligible} positive />
          <SummaryStat label={importAnyway ? "Already present (forcing in)" : "Already present (skipped)"} value={dupCount} muted />
          <SummaryStat label="Skipped / invalid" value={skipCount} muted />
        </div>

        {/* Already-present rows: listed in full, defaulting to skip, with an
            explicit override. Never a silent insert, never a silent drop. */}
        {dupCount > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50/60 p-3 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900">
                <p className="font-semibold">
                  {dupCount} row{dupCount === 1 ? "" : "s"} already look present in this account.
                </p>
                <p className="mt-0.5">
                  By default these are <strong>skipped</strong> (matched on date + amount + description).
                  Genuine same-day, same-amount duplicates do exist — if you've verified some of these
                  are genuinely missing, turn on <em>Import anyway</em> and they'll be imported as new
                  occurrences. Nothing is dropped or inserted without your choice.
                </p>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs cursor-pointer font-medium text-amber-900">
              <input
                type="checkbox"
                checked={importAnyway}
                onChange={(e) => setImportAnyway(e.target.checked)}
                className="w-3.5 h-3.5"
              />
              Import anyway — include the {dupCount} already-present row{dupCount === 1 ? "" : "s"}
            </label>

            <button
              type="button"
              onClick={() => setShowDupList((s) => !s)}
              className="text-xs text-amber-800 underline hover:text-amber-900"
            >
              {showDupList ? "Hide" : "Show"} the {dupCount} already-present row{dupCount === 1 ? "" : "s"}
            </button>

            {showDupList && (
              <div className="border rounded-md overflow-hidden bg-background max-h-64 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Description</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {alreadyPresentRows.map(({ idx, r }) => (
                      <TableRow key={idx}>
                        <TableCell className="text-xs">{r.row.transaction_date}</TableCell>
                        <TableCell className="text-right text-xs font-mono">{fmtMoney(r.row.amount)}</TableCell>
                        <TableCell className="text-xs max-w-md truncate">{r.row.description}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}

        <div className="border rounded-md overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {showSample.map((rawRow, idx) => {
                const r = normalized[idx];
                const isDup = dedupMap.has(idx);
                return (
                  <TableRow key={idx} className={!r.ok ? "bg-amber-50/40" : isDup ? "bg-muted/40" : ""}>
                    <TableCell className="text-xs text-muted-foreground">{idx + 1}</TableCell>
                    <TableCell className="text-xs">{r.ok ? r.row.transaction_date : "—"}</TableCell>
                    <TableCell className="text-right text-xs font-mono">{r.ok ? fmtMoney(r.row.amount) : "—"}</TableCell>
                    <TableCell className="text-xs max-w-md truncate">{r.ok ? r.row.description : (rawRow[mapping.columns?.description] || "(unparseable row)")}</TableCell>
                    <TableCell className="text-xs">
                      {!r.ok ? (
                        <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200">{r.reason}</Badge>
                      ) : isDup ? (
                        <Badge variant="outline" className="text-[10px]">Already imported</Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200">Will import</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {rawRows.length > showSample.length && (
                <TableRow><TableCell colSpan={5} className="text-xs text-muted-foreground text-center py-2">…and {rawRows.length - showSample.length} more rows</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <Alert className="bg-blue-50 border-blue-200">
          <AlertDescription className="text-blue-900 text-xs">
            Each row routes through <code>importBankTransaction</code>. Server-side dedup is the authority — the count above is a UX hint. Imported rows land with status <code>pending_coding</code>.
          </AlertDescription>
        </Alert>

        <div className="flex justify-between">
          <Button variant="outline" onClick={onBack} className="gap-1.5" disabled={committing}>
            <ArrowLeft className="w-4 h-4" /> Back
          </Button>
          <Button onClick={onCommit} disabled={committing || eligible === 0} className="gap-1.5">
            {committing ? <><Loader2 className="w-4 h-4 animate-spin" /> Importing…</> : <>Commit import ({eligible})</>}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SummaryStat({ label, value, positive, muted }) {
  return (
    <div className={`p-3 rounded-md border ${positive ? "bg-emerald-50 border-emerald-200" : muted ? "bg-muted/30" : ""}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-lg font-bold ${positive ? "text-emerald-700" : ""}`}>{value}</p>
    </div>
  );
}

function StepResult({ result, bankAccount, onAnotherFile, onReset }) {
  if (!result) return null;
  const everythingClean = result.errorCount === 0;
  return (
    <>
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {everythingClean
            ? <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            : <AlertTriangle className="w-5 h-5 text-amber-600" />}
          5. Import result
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryStat label="Created" value={result.createdCount} positive />
          <SummaryStat label="Already in CRM" value={result.dedupedCount} muted />
          <SummaryStat label="Skipped / invalid" value={result.skippedCount} muted />
          <SummaryStat label="Errors" value={result.errorCount} muted={result.errorCount === 0} />
        </div>

        {/* Vendor rules run automatically on every batch — show what they did. */}
        {result.ruleApply && (
          <Alert className="bg-blue-50 border-blue-200">
            <AlertDescription className="text-blue-900 text-xs">
              <strong>Vendor rules applied:</strong> {describeApplyResult(result.ruleApply)}.{" "}
              {result.ruleApply.needsFacility > 0 && (
                <>
                  Rows that still <em>need a home</em> belong to an LLC with more than one active
                  facility — pick the home for those at <a href="/expense-coding" className="underline">/expense-coding</a>.
                </>
              )}
            </AlertDescription>
          </Alert>
        )}
        {result.ruleApplyError && (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">
              Transactions imported fine, but vendor rules could not be applied: {result.ruleApplyError}.
              Use <strong>Apply rules to existing</strong> on the Expense Coding page to retry.
            </AlertDescription>
          </Alert>
        )}

        {/* Payee auto-match ran on this import's rows only, 100 at a time. */}
        {result.payeeMatchApply && !result.payeeMatchApplyError && (
          <Alert className="bg-blue-50 border-blue-200">
            <AlertDescription className="text-blue-900 text-xs">
              <strong>Payee auto-match:</strong> {describePayeeRun(result.payeeMatchApply)}.
            </AlertDescription>
          </Alert>
        )}
        {result.payeeMatchApplyError && (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">
              Transactions imported fine, but the payee auto-match did not fully run: {result.payeeMatchApplyError}.
              Use <strong>Re-run payee auto-match</strong> below to retry for this LLC — no re-import needed.
            </AlertDescription>
          </Alert>
        )}

        {result.receiptRun && (result.receiptRun.requested > 0 || result.receiptRun.recurringBills > 0 || result.receiptRun.unmatchedCards.length > 0 || result.receiptRun.failed > 0) && (
          <Alert className="bg-blue-50 border-blue-200">
            <AlertDescription className="text-blue-900 text-xs">
              <strong>Card receipts:</strong> {describeReceiptRun(result.receiptRun)}
            </AlertDescription>
          </Alert>
        )}

        {result.errors.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription className="space-y-1 text-xs">
              <p className="font-semibold">{result.errors.length} row{result.errors.length === 1 ? "" : "s"} failed:</p>
              <ul className="list-disc pl-5">
                {result.errors.slice(0, 8).map((e, i) => (
                  <li key={i}>row {e.rowIndex + 1}: {e.error}</li>
                ))}
                {result.errors.length > 8 && <li>…and {result.errors.length - 8} more</li>}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        <p className="text-sm text-muted-foreground">
          Newly-imported rows are visible at <a href="/transaction-reconciliation" className="underline">/transaction-reconciliation</a> for <strong>{bankAccount?.account_name}</strong>'s LLC, and at <a href="/expense-coding" className="underline">/expense-coding</a> for category assignment.
        </p>

        <div className="flex gap-2 justify-end">
          <Button variant="outline" onClick={onReset} className="gap-1.5"><RotateCcw className="w-4 h-4" /> Start over</Button>
          <Button variant="outline" onClick={onAnotherFile} className="gap-1.5"><FileText className="w-4 h-4" /> Import another file</Button>
          <Button asChild>
            <a href="/expense-coding">Code now <ArrowRight className="w-4 h-4 ml-1.5 inline" /></a>
          </Button>
        </div>
      </CardContent>
    </Card>
    <PayeeAutoMatchRerunCard defaultLlcId={bankAccount?.llc_id || ""} />
    </>
  );
}
