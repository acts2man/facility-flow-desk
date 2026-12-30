import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canAccess, canViewPayRates } from "@/lib/permissions";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  Plus, Minus, RefreshCw, Search, ShieldAlert, AlertCircle, Ban, ChevronDown,
  Link2, CheckCircle2, AlertTriangle, ArrowRight, Pencil, RotateCcw,
} from "lucide-react";
import { findCheckClearingMatches, clearCheck, findNullCheckCandidates, stampAndClear } from "@/lib/checkClearingMatch";
import { accountTypeOf } from "@/lib/financeUtils";
import { buildCompanyLevelChecker, COMPANY_LEVEL_VALUE, facilityIdFromPick } from "@/lib/companyLevelCoding";
import { buildCheckFacilityOptions, facilitySelectValue, lineMissingFacility, facilityIdToStore } from "@/lib/checkRegisterFacilities";
import {
  matchesCheckSearch, findDuplicateCheck, findDuplicateCheckDifferentAccount,
} from "@/lib/checkRegisterSearch";
import { checkVerifyKey } from "@/lib/paymentDecisions";
import { contractLaborPayeeError, formatPayPeriod, periodKey } from "@/lib/laborCheck";
import { fetchLaborCheckPeriods, recordLaborCheck } from "@/lib/laborCheckApi";
import {
  groupCodingCategories, workerAdvanceRowMissingStaff, workerAdvanceStaffError,
  staffPickerOptions, staffOptionLabels, isWorkerAdvanceCategoryId,
} from "@/lib/workerAdvances";

const STATUS_LABEL = {
  outstanding: "Outstanding",
  cleared: "Cleared",
  void: "Void",
};
const STATUS_BADGE = {
  outstanding: "bg-amber-50 text-amber-700 border-amber-200",
  cleared: "bg-emerald-50 text-emerald-700 border-emerald-200",
  void: "bg-slate-100 text-slate-600 border-slate-200",
};

function fmtMoney(n) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
function todayISO() {
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return new Date().toISOString().slice(0, 10);
}

/**
 * Map a SUCCESSFUL clear result (clearCheck / stampAndClear) to a toast. The
 * clear itself succeeded; the PR-4 coding replay may have coded the bank row,
 * been skipped (bank row already coded, or a legacy check with no stored
 * coding), or failed — surface which so the operator knows if manual coding is
 * still needed.
 */
function clearOutcomeToast(res, label = "Check") {
  if (res.coded) {
    return { title: `${label} cleared & auto-coded`, description: "The bank row is coded and flows into the P&L." };
  }
  if (res.error) {
    return {
      title: `${label} cleared, but auto-coding failed`,
      description: `${res.error} — code it manually in Expense Coding.`,
      variant: "destructive",
    };
  }
  if (res.skipped_reason === "already_coded") {
    return { title: `${label} cleared`, description: "Bank row was already coded — left as-is." };
  }
  // no_allocations (legacy check) / bank_row_not_found / undefined → plain clear.
  return { title: `${label} cleared` };
}

/**
 * Summarize a bulk clear/pair run: how many cleared, how many auto-coded, and how
 * many still need manual coding (coding replay failed). `prefix` is the lead
 * clause, e.g. "Cleared 4 checks" or "Paired and cleared 4 checks".
 */
function codingTally(prefix, coded, failedCoding) {
  let s = prefix;
  if (coded > 0) s += `, auto-coded ${coded}`;
  if (failedCoding > 0) s += `, ${failedCoding} need${failedCoding === 1 ? "s" : ""} manual coding`;
  return s;
}

/**
 * Inline Vendor combobox — picks an EXISTING vendor only (per architecture §3
 * rule 1: one Vendor per real-world payee; this page never creates vendors).
 */
function VendorPicker({ vendors, value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const selected = vendors.find(v => v.id === value);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return vendors.slice(0, 50);
    return vendors
      .filter(v => `${v.display_name || ""} ${v.legal_name || ""}`.toLowerCase().includes(q))
      .slice(0, 50);
  }, [vendors, q]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between border rounded-md px-3 py-2 text-sm bg-background hover:bg-accent disabled:opacity-50"
      >
        <span className={selected ? "" : "text-muted-foreground"}>
          {selected ? selected.display_name : "Select payee…"}
        </span>
        <ChevronDown className="w-4 h-4 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            <Input
              autoFocus
              placeholder="Search vendors…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-8"
            />
          </div>
          <div className="max-h-60 overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-sm text-muted-foreground text-center">No matches</div>
            ) : (
              filtered.map(v => (
                <button
                  type="button"
                  key={v.id}
                  onClick={() => { onChange(v.id); setOpen(false); setQuery(""); }}
                  className={`w-full text-left px-3 py-2 text-sm hover:bg-accent ${v.id === value ? "bg-accent/50" : ""}`}
                >
                  <div className="font-medium">{v.display_name}</div>
                  {v.legal_name && v.legal_name !== v.display_name && (
                    <div className="text-xs text-muted-foreground">{v.legal_name}</div>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Suggest the next check number for a bank account based on existing
 * register entries. Preserves the digit-width of the previous max so
 * leading zeros survive (0042 → 0043, 4112 → 4113).
 */
function suggestNextCheckNumber(existingForAccount) {
  let maxInt = 0;
  let maxWidth = 0;
  for (const r of existingForAccount) {
    const s = String(r.check_number || "").trim();
    if (!/^\d+$/.test(s)) continue;
    const n = parseInt(s, 10);
    if (n > maxInt) { maxInt = n; maxWidth = s.length; }
  }
  if (maxInt === 0) return "";
  const next = String(maxInt + 1);
  return next.length >= maxWidth ? next : next.padStart(maxWidth, "0");
}

// findDuplicateCheck now lives in @/lib/checkRegisterSearch (imported above) so it
// can be unit-tested alongside the register search predicates. Same rules, same
// behaviour — see that module's doc comment.

/**
 * Required confirmation before a check can be saved. Guards against #1401 —
 * an auto-suggested check number AND a wrong amount both went out unverified
 * because nothing made the operator look at the physical check.
 *
 * The parent owns `checked`/`onChange`; the parent is also responsible for
 * resetting `checked` back to false whenever the check number, payee, or
 * amount changes (see checkVerifyKey in @/lib/paymentDecisions).
 */
function VerifyPhysicalCheckField({ checked, onChange }) {
  return (
    <label className="flex items-start gap-2 text-sm cursor-pointer rounded-md border border-border p-3 bg-muted/20">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <span>
        I have verified the check number, payee, and amount against the physical check.
      </span>
    </label>
  );
}

/**
 * Non-blocking amber warning: the same check number + amount + payee already
 * exists on a DIFFERENT bank account — a likely copy/paste error picking the
 * wrong account, not a duplicate-number violation (that's findDuplicateCheck,
 * which blocks).
 */
function DifferentAccountDuplicateWarning({ dupe, bankAccountById, vendorById }) {
  if (!dupe) return null;
  const acct = bankAccountById[dupe.bank_account_id];
  const payee = vendorById[dupe.vendor_id]?.display_name || dupe.memo?.trim() || "Unknown payee";
  const date = dupe.check_date ? format(parseISO(dupe.check_date), "MMM d, yyyy") : "no date";
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 flex items-start gap-2">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
      <span>
        Check #{String(dupe.check_number).trim()} for {payee} at {fmtMoney(dupe.amount)} already exists on{" "}
        <strong>{acct ? `${acct.account_name}${acct.last_four ? ` ••${acct.last_four}` : ""}` : "a different bank account"}</strong>{" "}
        (dated {date}). If this is the same check, you may have picked the wrong account.
      </span>
    </div>
  );
}

/**
 * The payroll-check guard on Check Register manual entry (Add only — never
 * shown on RecordPaymentDialog, which IS the correct payout flow). A vendor
 * linked to a Staff record (Vendor.staff_id) is very likely a payroll payee;
 * checks for them must be recorded from the payout screen (RecordPaymentDialog
 * / payout_run_mark_paid) so the payout learns it was paid. Recording it here
 * directly is exactly how the 9/10 incident happened: the payout never
 * cleared, so record_contractor_payment then rejected the same check numbers
 * as duplicates.
 *
 * Override is Leadership-only (canViewPayRates: app_manager, executive_director,
 * office_manager) and requires a typed reason, persisted onto the memo for an
 * audit trail.
 */
// A check to a worker is their payout. It is coded to 320 Contract Labor and
// recorded by record_labor_check() for the days, adjustments and advance the
// checks-to-cut list used, so it reaches their 1099. Only the pay period is
// asked for; no rate, day count or gross is ever shown here.
function LaborPayoutPanel({ periods, loading, error, value, onChange }) {
  return (
    <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-2">
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span>
          This payee is a worker, so this check is logged as their payout: coded to 320 Contract
          Labor and counted on their 1099. The amount must match the checks-to-cut list for this
          worker, company and pay period.
        </span>
      </div>
      <div>
        <label className="block font-medium mb-1">Pay period *</label>
        <Select value={value} onValueChange={onChange} disabled={loading || !!error}>
          <SelectTrigger className="bg-background"><SelectValue placeholder={loading ? "Loading…" : "Select pay period…"} /></SelectTrigger>
          <SelectContent>
            {(periods || []).map(p => (
              <SelectItem key={periodKey(p)} value={periodKey(p)}>
                {formatPayPeriod(p)}{p.pay_date ? ` (payout ${format(parseISO(p.pay_date), "MMM d")})` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && <p className="mt-1 text-red-700">{error}</p>}
      </div>
    </div>
  );
}

function PayrollGuardBanner({ canOverride, overrideChecked, onOverrideChange, overrideReason, onReasonChange }) {
  return (
    <div className="rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-800 space-y-2">
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span>
          Leadership only: record this worker check as a plain check, NOT as their payout. Nothing is
          marked paid and it does not reach their 1099 through a payout.{" "}
          <Link to="/payments" className="underline font-medium">Payout screen</Link>
        </span>
      </div>
      {canOverride && (
        <div className="space-y-2 pt-1 border-t border-red-200">
          <label className="flex items-start gap-2 cursor-pointer font-medium">
            <Checkbox checked={overrideChecked} onCheckedChange={(v) => onOverrideChange(v === true)} className="mt-0.5" />
            <span>Override — record it as a plain check on purpose.</span>
          </label>
          {overrideChecked && (
            <div>
              <label className="block font-medium mb-1">Reason for override *</label>
              <textarea
                value={overrideReason}
                onChange={(e) => onReasonChange(e.target.value)}
                className="w-full h-16 border border-red-300 rounded-md p-2 text-xs bg-background"
                placeholder="Why is this payroll check being recorded outside the payout screen?"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Soft, dismissible warning only — never a save-blocker. Multiple checkbooks per
// company are normal (see the Accounting Exceptions rules "duplicate_check_number"
// / "check_number_cross_account_reuse"), so this never prevents saving; it only
// flags a typed number that falls well outside that account's recent range, which
// is worth a second look before printing.
function checkNumberOutOfRange(typed, existingForAccount) {
  const s = String(typed || "").trim();
  if (!/^\d+$/.test(s)) return false;
  const n = parseInt(s, 10);
  const nums = existingForAccount
    .map(r => String(r.check_number || "").trim())
    .filter(x => /^\d+$/.test(x))
    .map(x => parseInt(x, 10));
  if (nums.length < 3) return false; // not enough history to judge a "recent range"
  const recent = nums.slice(-25); // most recently entered, not necessarily sorted by number
  const lo = Math.min(...recent);
  const hi = Math.max(...recent);
  const span = Math.max(hi - lo, 25);
  return n < lo - span || n > hi + span;
}

export default function CheckRegister() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const allowed = canAccess(functionalRole, user?.role, "/check-register");

  const [view, setView] = useState("register"); // "register" | "suggested"
  const [statusFilter, setStatusFilter] = useState("outstanding");
  const [bankAccountFilter, setBankAccountFilter] = useState("all");
  const [vendorSearch, setVendorSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [voidingEntry, setVoidingEntry] = useState(null);
  const [editingEntry, setEditingEntry] = useState(null);

  const { data: entries = [], isLoading, refetch } = useQuery({
    queryKey: ["check-register-all"],
    queryFn: () => listAll("CheckRegister", "-check_date"),
    enabled: allowed,
  });

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts-active"],
    queryFn: () => base44.entities.BankAccount.list("account_name", 500),
    enabled: allowed,
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors-active-for-register"],
    queryFn: async () => {
      const all = await listAll("Vendor", "display_name");
      return all.filter(v => v.is_active !== false);
    },
    enabled: allowed,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => listAll("ExpenseCategory", "name"),
    enabled: allowed,
  });

  // Sources needed by the Add Check allocation grid + refund payee picker.
  // Facilities feed the per-row facility dropdown (constrained to the check's
  // LLC in the dialog); residents feed the optional per-row resident tag and the
  // refund payee union; payer aliases + billing contacts round out the refund
  // payee union; invoices back the optional "link to invoice" for refunds.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: allowed,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
    enabled: allowed,
  });
  const companyLevelInfo = useMemo(() => buildCompanyLevelChecker(llcs, facilities), [llcs, facilities]);
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
    enabled: allowed,
  });
  // Staff feed the per-row Staff picker (active only in the dropdown). A line
  // coded to 150 Worker Advances (Repayable) MUST name the staff member the
  // advance went to — see validateAllocationSplit / src/lib/workerAdvances.js.
  const { data: staff = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
    enabled: allowed,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    enabled: allowed,
  });
  const { data: billingContacts = [] } = useQuery({
    queryKey: ["billing-contacts"],
    queryFn: () => base44.entities.BillingContact.list("name"),
    enabled: allowed,
  });
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "for-check-register"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
    enabled: allowed,
  });

  const bankAccountById = useMemo(
    () => Object.fromEntries(bankAccounts.map(b => [b.id, b])),
    [bankAccounts]
  );
  const vendorById = useMemo(
    () => Object.fromEntries(vendors.map(v => [v.id, v])),
    [vendors]
  );
  const categoryById = useMemo(
    () => Object.fromEntries(categories.map(c => [c.id, c])),
    [categories]
  );

  const filtered = useMemo(() => {
    const q = vendorSearch.trim();
    return entries.filter(e => {
      if (statusFilter !== "all" && e.status !== statusFilter) return false;
      if (bankAccountFilter !== "all" && e.bank_account_id !== bankAccountFilter) return false;
      if (dateFrom && e.check_date && e.check_date < dateFrom) return false;
      if (dateTo && e.check_date && e.check_date > dateTo) return false;
      // Payee / memo / check # / LLC / amount — see src/lib/checkRegisterSearch.js.
      // Amount matching is why this isn't a bare `.includes`: the query and the
      // haystack are both stripped of $ and commas first.
      if (q && !matchesCheckSearch(e, vendorById[e.vendor_id], q)) return false;
      return true;
    });
  }, [entries, statusFilter, bankAccountFilter, vendorSearch, dateFrom, dateTo, vendorById]);

  if (!allowed) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="w-4 h-4 text-destructive" />
              Access denied
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            You don't have access to the check register.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold">Check Register</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Forward-record checks as you write them. Entries match to cleared bank rows on import (Phase 1b-2).
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Reload
          </Button>
          <Button size="sm" onClick={() => setAddOpen(true)} className="gap-1.5">
            <Plus className="w-4 h-4" /> Add Check
          </Button>
        </div>
      </div>

      <div className="flex gap-1 mb-4 border-b">
        <button
          onClick={() => setView("register")}
          className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
            view === "register"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Register
        </button>
        <button
          onClick={() => setView("suggested")}
          className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors inline-flex items-center gap-1.5 ${
            view === "suggested"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <Link2 className="w-3.5 h-3.5" /> Suggested clears
        </button>
      </div>

      {view === "suggested" && (
        <SuggestedClearsPanel vendorById={vendorById} bankAccountById={bankAccountById} />
      )}

      {view === "register" && (<>
      <Card className="mb-4">
        <CardContent className="pt-6">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="outstanding">Outstanding</SelectItem>
                <SelectItem value="cleared">Cleared</SelectItem>
                <SelectItem value="void">Void</SelectItem>
                <SelectItem value="all">All statuses</SelectItem>
              </SelectContent>
            </Select>
            <Select value={bankAccountFilter} onValueChange={setBankAccountFilter}>
              <SelectTrigger className="w-[220px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All bank accounts</SelectItem>
                {bankAccounts.map(b => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.account_name} {b.last_four ? `••${b.last_four}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search check #, payee, memo, or amount…"
                value={vendorSearch}
                onChange={(e) => setVendorSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-[160px]" />
            <span className="text-xs text-muted-foreground">to</span>
            <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-[160px]" />
            <span className="ml-auto text-xs text-muted-foreground">
              {isLoading ? "Loading…" : `${filtered.length} of ${entries.length}`}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {filtered.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground">
              <AlertCircle className="w-6 h-6 mx-auto mb-2 opacity-50" />
              {isLoading ? "Loading…" : statusFilter === "outstanding"
                ? "No outstanding checks. Use Add Check when you write one."
                : "No entries match the current filters."}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Payee</TableHead>
                  <TableHead>Bank Account</TableHead>
                  <TableHead>LLC</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(e => {
                  const v = vendorById[e.vendor_id];
                  const b = bankAccountById[e.bank_account_id];
                  const c = categoryById[e.category_id];
                  const isRefund = e.check_type === "refund";
                  // Non-vendor refund payees have no vendor_id column to point at,
                  // so their name rides in memo (see AddCheckDialog). Surface it as
                  // the payee line, and suppress the memo sub-line when it IS the payee.
                  const payeeName = v?.display_name || (isRefund && e.memo ? e.memo : "") || "—";
                  const showMemoSub = e.memo && e.memo !== payeeName;
                  const allocCount = Array.isArray(e.allocations) ? e.allocations.length : 0;
                  return (
                    <TableRow key={e.id}>
                      <TableCell className="font-mono text-xs">{e.check_number}</TableCell>
                      <TableCell className="text-sm">
                        {e.check_date ? format(parseISO(e.check_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-sm flex items-center gap-1.5">
                          <span className="truncate max-w-[200px]">{payeeName}</span>
                          {isRefund && (
                            <Badge variant="outline" className="text-[10px] bg-violet-50 text-violet-700 border-violet-200 gap-0.5 shrink-0">
                              <RotateCcw className="w-2.5 h-2.5" /> Refund
                            </Badge>
                          )}
                        </div>
                        {showMemoSub && <div className="text-xs text-muted-foreground">{e.memo}</div>}
                      </TableCell>
                      <TableCell className="text-xs">
                        {b ? <>{b.account_name} {b.last_four ? <span className="font-mono text-muted-foreground">••{b.last_four}</span> : null}</> : "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{e.llc_id || "—"}</TableCell>
                      <TableCell className="text-right text-sm">{fmtMoney(e.amount)}</TableCell>
                      <TableCell className="text-xs">
                        {c?.name || "—"}
                        {allocCount > 1 && <span className="text-muted-foreground"> (split {allocCount})</span>}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-[10px] ${STATUS_BADGE[e.status] || ""}`}>
                          {STATUS_LABEL[e.status] || e.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {e.status !== "void" && (
                          <div className="flex items-center gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Edit"
                              onClick={() => setEditingEntry(e)}
                            >
                              <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Void"
                              onClick={() => setVoidingEntry(e)}
                            >
                              <Ban className="w-3.5 h-3.5 text-muted-foreground" />
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      </>)}

      {addOpen && (
        <AddCheckDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          bankAccounts={bankAccounts}
          vendors={vendors}
          categories={categories}
          facilities={facilities}
          companyLevelInfo={companyLevelInfo}
          residents={residents}
          staff={staff}
          payerAliases={payerAliases}
          billingContacts={billingContacts}
          invoices={invoices}
          existingEntries={entries}
          bankAccountById={bankAccountById}
          vendorById={vendorById}
          canOverridePayrollGuard={canViewPayRates(functionalRole)}
          onCreated={() => qc.invalidateQueries({ queryKey: ["check-register-all"] })}
        />
      )}
      {voidingEntry && (
        <VoidDialog
          entry={voidingEntry}
          vendorById={vendorById}
          onClose={() => setVoidingEntry(null)}
          onVoided={() => qc.invalidateQueries({ queryKey: ["check-register-all"] })}
        />
      )}
      {editingEntry && (
        <EditCheckDialog
          entry={editingEntry}
          open={!!editingEntry}
          onOpenChange={(o) => { if (!o) setEditingEntry(null); }}
          bankAccounts={bankAccounts}
          vendors={vendors}
          categories={categories}
          facilities={facilities}
          companyLevelInfo={companyLevelInfo}
          residents={residents}
          staff={staff}
          payerAliases={payerAliases}
          billingContacts={billingContacts}
          invoices={invoices}
          existingEntries={entries}
          bankAccountById={bankAccountById}
          vendorById={vendorById}
          onSaved={() => qc.invalidateQueries({ queryKey: ["check-register-all"] })}
        />
      )}
    </div>
  );
}

/**
 * Suggested clears — matches outstanding checks to cleared bank debits and lets
 * the user confirm each (or bulk-confirm the unambiguous ones). Suggest-then-
 * confirm only: NEVER auto-clears. Clearing is status-only (see
 * src/lib/checkClearingMatch.js) — no allocation, no reconcile, no coding.
 */
function SuggestedClearsPanel({ vendorById, bankAccountById }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [clearingId, setClearingId] = useState(null);
  const [bulkRunning, setBulkRunning] = useState(false);

  const { data: matches = [], isLoading, refetch } = useQuery({
    queryKey: ["check-clearing-matches"],
    queryFn: findCheckClearingMatches,
  });

  const exactMatches = useMemo(() => matches.filter(m => m.confidence === "exact"), [matches]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["check-clearing-matches"] });
    qc.invalidateQueries({ queryKey: ["check-register-all"] });
    qc.invalidateQueries({ queryKey: ["null-check-candidates"] });
  };

  const handleClear = async (entryId, txId) => {
    setClearingId(entryId);
    try {
      const res = await clearCheck(entryId, txId);
      if (res.ok) {
        toast(clearOutcomeToast(res));
      } else if (res.error === "already_cleared") {
        toast({ title: "Already cleared elsewhere", description: "Refreshing suggestions.", variant: "destructive" });
      } else {
        toast({ title: "Clear failed", description: res.error, variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Clear failed", description: err.message, variant: "destructive" });
    } finally {
      setClearingId(null);
      invalidate();
    }
  };

  const handleClearAllExact = async () => {
    if (exactMatches.length === 0) return;
    setBulkRunning(true);
    let cleared = 0, coded = 0, failedCoding = 0;
    try {
      // Sequential — keeps the race guard in clearCheck meaningful and avoids
      // hammering the adapter. Each is best-effort; a single failure doesn't
      // abort the batch. PR 4: tally the auto-coding outcome per clear.
      for (const m of exactMatches) {
        const res = await clearCheck(m.check_register_entry.id, m.bank_transaction.id).catch(() => ({ ok: false }));
        if (res.ok) {
          cleared += 1;
          if (res.coded) coded += 1;
          else if (res.error) failedCoding += 1;
        }
      }
      toast({ title: codingTally(`Cleared ${cleared} check${cleared === 1 ? "" : "es"}`, coded, failedCoding) });
    } finally {
      setBulkRunning(false);
      invalidate();
    }
  };

  return (
    <div className="space-y-4">
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <Link2 className="w-4 h-4" /> Suggested clears
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-1">
            Outstanding checks matched to a cleared bank debit by account + check # + amount. A pre-coded check also auto-codes its bank row on clear; a check with no stored coding clears status-only. Clearing never reconciles the bank row.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Rescan
          </Button>
          <Button
            size="sm"
            onClick={handleClearAllExact}
            disabled={exactMatches.length === 0 || bulkRunning}
            className="gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4" />
            {bulkRunning ? "Clearing…" : `Clear all exact (${exactMatches.length})`}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {matches.length === 0 ? (
          <div className="text-center py-12 text-sm text-muted-foreground">
            <AlertCircle className="w-6 h-6 mx-auto mb-2 opacity-50" />
            {isLoading ? "Scanning…" : "No outstanding checks match a cleared bank debit right now."}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Payee</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Check date</TableHead>
                <TableHead>Bank Account</TableHead>
                <TableHead>Matched bank debit</TableHead>
                <TableHead>Match</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {matches.map(({ check_register_entry: e, bank_transaction: bt, confidence }) => {
                const v = vendorById[e.vendor_id];
                const b = bankAccountById[e.bank_account_id];
                const busy = clearingId === e.id;
                return (
                  <TableRow key={`${e.id}-${bt.id}`}>
                    <TableCell className="font-mono text-xs">{e.check_number}</TableCell>
                    <TableCell>
                      <div className="font-medium text-sm">{v?.display_name || "—"}</div>
                      {e.memo && <div className="text-xs text-muted-foreground">{e.memo}</div>}
                    </TableCell>
                    <TableCell className="text-right text-sm">{fmtMoney(e.amount)}</TableCell>
                    <TableCell className="text-sm">
                      {e.check_date ? format(parseISO(e.check_date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {b ? <>{b.account_name} {b.last_four ? <span className="font-mono text-muted-foreground">••{b.last_four}</span> : null}</> : "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <ArrowRight className="w-3 h-3 shrink-0" />
                        <div>
                          <div className="text-foreground">
                            {bt.transaction_date ? format(parseISO(bt.transaction_date), "MMM d, yyyy") : "—"} · {fmtMoney(Math.abs(bt.amount))}
                          </div>
                          {bt.description && <div className="max-w-xs truncate">{bt.description}</div>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {confidence === "exact" ? (
                        <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 gap-1">
                          <CheckCircle2 className="w-3 h-3" /> Exact
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200 gap-1">
                          <AlertTriangle className="w-3 h-3" /> Needs review
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant={confidence === "exact" ? "default" : "outline"}
                        size="sm"
                        disabled={busy || bulkRunning}
                        onClick={() => handleClear(e.id, bt.id)}
                      >
                        {busy ? "Clearing…" : "Confirm clear"}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {matches.some(m => m.confidence === "ambiguous") && (
          <div className="px-4 py-3 text-xs text-amber-700 border-t bg-amber-50/50 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            Some debits match more than one outstanding check (same account, number, and amount). Confirm those individually — they're excluded from "Clear all exact".
          </div>
        )}
      </CardContent>
    </Card>

    <NullCheckDebitsPanel
      vendorById={vendorById}
      bankAccountById={bankAccountById}
      invalidate={invalidate}
    />
    </div>
  );
}

/**
 * Unmatched CHECK debits — imported bank rows labeled "CHECK" that carry NO
 * check_number, so findCheckClearingMatches can never join them. Per row we show
 * a dropdown of candidate outstanding checks (same LLC + amount, within the date
 * window from findNullCheckCandidates). Picking one stamps the number onto the
 * bank row and clears the check (stampAndClear). Bulk "Auto-pair all exact" only
 * touches rows in a clean equal-count (LLC, amount) group.
 */
function NullCheckDebitsPanel({ vendorById, bankAccountById, invalidate }) {
  const { toast } = useToast();
  const [selected, setSelected] = useState({}); // bankRowId -> chosen check id
  const [pairingId, setPairingId] = useState(null);
  const [bulkRunning, setBulkRunning] = useState(false);

  const { data: items = [], isLoading, refetch } = useQuery({
    queryKey: ["null-check-candidates"],
    queryFn: findNullCheckCandidates,
  });

  const exactCount = useMemo(() => items.filter(i => i.group_exact).length, [items]);

  // Effective selection for a row: explicit pick, else auto-select when there's
  // exactly one candidate.
  const chosenIdFor = (item) => {
    const explicit = selected[item.bank_transaction.id];
    if (explicit) return explicit;
    return item.candidates.length === 1 ? item.candidates[0].id : "";
  };

  const handlePair = async (item, checkId) => {
    const check = item.candidates.find(c => c.id === checkId);
    if (!check) return;
    setPairingId(item.bank_transaction.id);
    try {
      const res = await stampAndClear(item.bank_transaction.id, check.id, check.check_number);
      if (res.ok) {
        toast(clearOutcomeToast(res, `Check #${check.check_number}`));
      } else if (res.error === "bank_row_not_eligible") {
        toast({ title: "Bank row no longer eligible", description: "Refreshing.", variant: "destructive" });
      } else if (res.stamped) {
        toast({ title: "Stamped but not cleared", description: "A rescan will pair it.", variant: "destructive" });
      } else {
        toast({ title: "Pair failed", description: res.error, variant: "destructive" });
      }
    } catch (err) {
      toast({ title: "Pair failed", description: err.message, variant: "destructive" });
    } finally {
      setPairingId(null);
      invalidate();
    }
  };

  const handleAutoPairExact = async () => {
    const exactItems = items.filter(i => i.group_exact);
    if (exactItems.length === 0) return;
    setBulkRunning(true);
    // Identical-amount checks within one LLC are interchangeable, so assign
    // greedily. Track consumed check ids so no outstanding check is used twice.
    const consumed = new Set();
    let paired = 0, coded = 0, failedCoding = 0;
    try {
      for (const it of exactItems) {
        const cand = it.candidates.find(c => !consumed.has(c.id));
        if (!cand) continue;
        const res = await stampAndClear(it.bank_transaction.id, cand.id, cand.check_number).catch(() => ({ ok: false }));
        if (res.ok) {
          consumed.add(cand.id); paired += 1;
          if (res.coded) coded += 1;
          else if (res.error) failedCoding += 1;
        }
      }
      toast({ title: codingTally(`Paired and cleared ${paired} check${paired === 1 ? "" : "es"}`, coded, failedCoding) });
    } finally {
      setBulkRunning(false);
      invalidate();
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> Unmatched CHECK debits — needs a check number
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-1">
            Imported bank rows labeled CHECK with no number. Pick which outstanding check each one is, or auto-pair identical ones.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Rescan
          </Button>
          <Button
            size="sm"
            onClick={handleAutoPairExact}
            disabled={exactCount === 0 || bulkRunning}
            className="gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4" />
            {bulkRunning ? "Pairing…" : `Auto-pair all exact (${exactCount})`}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {items.length === 0 ? (
          <div className="text-center py-12 text-sm text-muted-foreground">
            <AlertCircle className="w-6 h-6 mx-auto mb-2 opacity-50" />
            {isLoading ? "Scanning…" : "No unmatched CHECK debits without a number right now."}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bank debit</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Bank Account</TableHead>
                <TableHead>Which check?</TableHead>
                <TableHead>Group</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const bt = item.bank_transaction;
                const b = bankAccountById[bt.bank_account_id];
                const busy = pairingId === bt.id;
                const chosenId = chosenIdFor(item);
                const hasCandidates = item.candidates.length > 0;
                return (
                  <TableRow key={bt.id}>
                    <TableCell className="text-sm">
                      <div className="font-medium">
                        {bt.transaction_date ? format(parseISO(bt.transaction_date), "MMM d, yyyy") : "—"}
                      </div>
                      <div className="text-xs text-muted-foreground max-w-xs truncate">
                        {bt.description || "CHECK"}
                      </div>
                    </TableCell>
                    <TableCell className="text-right text-sm">{fmtMoney(Math.abs(bt.amount))}</TableCell>
                    <TableCell className="text-xs">
                      {b ? <>{b.account_name} {b.last_four ? <span className="font-mono text-muted-foreground">••{b.last_four}</span> : null}</> : "—"}
                    </TableCell>
                    <TableCell className="min-w-[240px]">
                      {hasCandidates ? (
                        <Select
                          value={chosenId || undefined}
                          onValueChange={(v) => setSelected(prev => ({ ...prev, [bt.id]: v }))}
                          disabled={busy || bulkRunning}
                        >
                          <SelectTrigger className="w-full"><SelectValue placeholder="Select check…" /></SelectTrigger>
                          <SelectContent>
                            {item.candidates.map(c => (
                              <SelectItem key={c.id} value={c.id}>
                                #{c.check_number} · {vendorById[c.vendor_id]?.display_name || "—"} · {c.check_date ? format(parseISO(c.check_date), "MMM d, yyyy") : "—"}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="text-xs text-muted-foreground">No matching outstanding check</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {item.group_exact ? (
                        <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 gap-1">
                          <CheckCircle2 className="w-3 h-3" /> Exact
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200 gap-1">
                          <AlertTriangle className="w-3 h-3" /> Pick
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      {hasCandidates && (
                        <Button
                          size="sm"
                          disabled={busy || bulkRunning || !chosenId}
                          onClick={() => handlePair(item, chosenId)}
                        >
                          {busy ? "Pairing…" : "Pair & clear"}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Generic searchable single-select combobox (same popover mechanics as
 * VendorPicker). options: [{ value, label, sublabel? }]. Backs the refund payee
 * union picker and the optional invoice link.
 */
function SearchCombo({ options, value, onChange, placeholder = "Select…", searchPlaceholder = "Search…", disabled }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const selected = options.find(o => o.value === value);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return options.slice(0, 50);
    return options.filter(o => `${o.label} ${o.sublabel || ""}`.toLowerCase().includes(q)).slice(0, 50);
  }, [options, q]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between border rounded-md px-3 py-2 text-sm bg-background hover:bg-accent disabled:opacity-50"
      >
        <span className={selected ? "truncate" : "text-muted-foreground truncate"}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full bg-popover border rounded-md shadow-lg">
          <div className="p-2 border-b">
            <Input autoFocus placeholder={searchPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} className="h-8" />
          </div>
          <div className="max-h-60 overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-sm text-muted-foreground text-center">No matches</div>
            ) : (
              filtered.map(o => (
                <button
                  type="button"
                  key={o.value}
                  onClick={() => { onChange(o.value); setOpen(false); setQuery(""); }}
                  className={`w-full text-left px-3 py-2 text-sm hover:bg-accent ${o.value === value ? "bg-accent/50" : ""}`}
                >
                  <div className="font-medium">{o.label}</div>
                  {o.sublabel && <div className="text-xs text-muted-foreground">{o.sublabel}</div>}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One line of the Add Check allocation split — a trimmed mirror of ExpenseCoding
 * AllocationRow: facility + category + optional resident + optional staff +
 * amount + notes. `facilities` is already constrained to the check's LLC and
 * `categories` already filtered by account_type (expense AND non-expense for a
 * payment, income for a refund) and deduped. The row shape
 * {facility_id, expense_category_id, resident_id, staff_id, amount, notes}
 * matches what a manual coding produces, so clearing can replay it onto the
 * bank row (transaction_allocation carries all of these columns).
 *
 * Staff is REQUIRED when the category is 150 Worker Advances (Repayable): an
 * advance that isn't attached to a person is untrackable. Every other category
 * leaves it optional. Resident is optional and unchanged.
 */
function CheckAllocationRow({ alloc, categories, facilities, companyLabel = null, residents, staff, onChange, onRemove, canRemove }) {
  const sortedResidents = useMemo(
    () => [...residents].sort((a, b) =>
      `${a.first_name || ""} ${a.last_name || ""}`.localeCompare(`${b.first_name || ""} ${b.last_name || ""}`)),
    [residents]
  );
  // Active staff only, sorted by last name; keep a now-inactive selection
  // visible so editing an old advance still shows who it went to.
  const staffOptions = useMemo(() => staffPickerOptions(staff, { keepId: alloc.staff_id }), [staff, alloc.staff_id]);
  // "Last, First" labels (matching the sort). No facility/LLC suffix — see
  // staffOptionLabel; identical names get a job-title suffix instead.
  const staffLabels = useMemo(() => staffOptionLabels(staffOptions), [staffOptions]);
  // Payment coding shows non-expense categories (150 advances, 9xx intercompany /
  // owner draw / reimbursables) under their own heading so nobody picks one by
  // accident. Refund (income) coding has no non-expense group.
  const { expense: expenseCats, nonExpense: nonExpenseCats } = useMemo(() => groupCodingCategories(categories), [categories]);
  const isAdvance = isWorkerAdvanceCategoryId(categories, alloc.expense_category_id);
  const staffMissing = workerAdvanceRowMissingStaff(categories, alloc);
  const catLabel = c => (c.code ? `${c.code} - ${c.name}` : c.name);

  return (
    <div className="space-y-3 p-3 border border-border rounded-md bg-muted/20">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs mb-1 block font-semibold">Facility *</label>
          <Select value={facilitySelectValue(alloc.facility_id, !!companyLabel)} onValueChange={v => onChange({ ...alloc, facility_id: facilityIdFromPick(v) || "" })}>
            <SelectTrigger className="h-9 text-sm">
              <SelectValue placeholder={facilities.length ? "Select facility" : "Pick a bank account first"} />
            </SelectTrigger>
            <SelectContent>
              {companyLabel && <SelectItem value={COMPANY_LEVEL_VALUE}>{companyLabel}</SelectItem>}
              {facilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <label className="text-xs mb-1 block font-semibold">Category *</label>
          <Select value={alloc.expense_category_id || ""} onValueChange={v => onChange({ ...alloc, expense_category_id: v })}>
            <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select category" /></SelectTrigger>
            <SelectContent>
              {nonExpenseCats.length === 0 ? (
                expenseCats.map(c => <SelectItem key={c.id} value={c.id}>{catLabel(c)}</SelectItem>)
              ) : (
                <>
                  <SelectGroup>
                    <SelectLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">Expense</SelectLabel>
                    {expenseCats.map(c => <SelectItem key={c.id} value={c.id}>{catLabel(c)}</SelectItem>)}
                  </SelectGroup>
                  <SelectGroup>
                    <SelectLabel className="text-[11px] uppercase tracking-wide text-muted-foreground border-t border-border mt-1 pt-2">
                      Non-expense
                    </SelectLabel>
                    {nonExpenseCats.map(c => <SelectItem key={c.id} value={c.id}>{catLabel(c)}</SelectItem>)}
                  </SelectGroup>
                </>
              )}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs mb-1 block font-semibold">Resident (optional)</label>
          <Select value={alloc.resident_id || "none"} onValueChange={v => onChange({ ...alloc, resident_id: v === "none" ? null : v })}>
            <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="None" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              {sortedResidents.map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <label className={`text-xs mb-1 block font-semibold ${staffMissing ? "text-red-600" : ""}`}>
            Staff {isAdvance ? "*" : "(optional)"}
          </label>
          <Select value={alloc.staff_id || "none"} onValueChange={v => onChange({ ...alloc, staff_id: v === "none" ? null : v })}>
            <SelectTrigger className={`h-9 text-sm ${staffMissing ? "border-red-400 ring-1 ring-red-300" : ""}`}>
              <SelectValue placeholder="None" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              {staffOptions.map(s => <SelectItem key={s.id} value={s.id}>{staffLabels.get(s.id)}</SelectItem>)}
            </SelectContent>
          </Select>
          {staffMissing && (
            <p className="text-[11px] text-red-600 mt-1">
              A worker advance must name the staff member it went to.
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs mb-1 block font-semibold">Amount *</label>
          <Input
            type="number"
            step="0.01"
            min="0"
            inputMode="decimal"
            className="h-9 text-sm"
            value={alloc.amount === 0 ? "" : alloc.amount}
            onChange={e => onChange({ ...alloc, amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
            placeholder="0.00"
          />
        </div>
      </div>

      <div>
        <label className="text-xs mb-1 block font-semibold">Notes (optional)</label>
        <Input className="h-9 text-sm" value={alloc.notes || ""} onChange={e => onChange({ ...alloc, notes: e.target.value })} placeholder="Who / what / why" />
      </div>

      {canRemove && (
        <div className="flex justify-end">
          <Button size="sm" variant="outline" className="gap-1 text-destructive hover:text-destructive h-7 text-xs" onClick={onRemove}>
            <Minus className="w-3 h-3" /> Remove line
          </Button>
        </div>
      )}
    </div>
  );
}

// ── Shared coding logic + UI (used identically by Add and Edit) ──────────────
// PR 3 extracts PR 2's inline allocation-grid + type-toggle so Add Check and
// Edit Check drive ONE implementation. These pure helpers mirror the memos PR 2
// built inside AddCheckDialog; the components below render the same JSX PR 2
// shipped. Keeping them here means a change to the grid changes both dialogs.

// Facilities constrained to the check's LLC (derived from the bank account),
// mirroring how a coded transaction's allocations are scoped to its BankAccount's
// LLC in ExpenseCoding.
function buildLlcFacilities(facilities, derivedLlc, isCompanyLevel = false) {
  return buildCheckFacilityOptions(facilities, derivedLlc, isCompanyLevel);
}

// Allocation category vocabulary: expense AND non-expense categories for a
// payment (a check absolutely can be a worker advance, an owner draw or an
// intercompany transfer — those are non_expense, not invisible), income (refund)
// categories for a refund. The refund vocabulary is unchanged: income only.
// Active only; deduped by code+name; ordered by numeric code (mirrors
// ExpenseCoding AllocationRow). The row groups non-expense under its own heading.
function buildGridCategories(categories, isRefund) {
  const allowed = isRefund ? ["income"] : ["expense", "non_expense"];
  const deduped = new Map();
  categories
    .filter(c => c.active !== false && allowed.includes(accountTypeOf(c)))
    .forEach(c => {
      const key = `${c.code}-${c.name}`.toLowerCase();
      if (!deduped.has(key)) deduped.set(key, c);
    });
  return Array.from(deduped.values()).sort((a, b) => (Number(a.code) || 0) - (Number(b.code) || 0));
}

// 970 = Customer Refunds & Allowances — the default first-row category for refunds.
function find970Category(gridCategories) {
  return gridCategories.find(c => String(c.code).trim() === "970") || null;
}

// Refund payee union: vendors + payer aliases + residents + billing contacts,
// each tagged by kind. Vendors route to vendor_id; the rest have no FK column on
// check_register, so their name is recorded in memo on save.
function buildRefundPayeeOptions({ vendors, payerAliases, residents, billingContacts }) {
  const opts = [];
  vendors.forEach(v => opts.push({ value: `vendor:${v.id}`, label: v.display_name || v.legal_name || "Vendor", sublabel: "Vendor" }));
  payerAliases.forEach(p => opts.push({ value: `payer_alias:${p.id}`, label: p.alias || "Payer", sublabel: "Payer / insurer" }));
  residents.forEach(r => opts.push({ value: `resident:${r.id}`, label: `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Resident", sublabel: "Resident" }));
  billingContacts.forEach(bc => opts.push({ value: `billing_contact:${bc.id}`, label: bc.name || "Billing contact", sublabel: bc.type ? `Billing contact · ${bc.type}` : "Billing contact" }));
  return opts;
}

// Optional invoice link (refund only), constrained to the check's LLC.
function buildInvoiceOptions(invoices, derivedLlc) {
  return invoices
    .filter(inv => !derivedLlc || inv.llc_id === derivedLlc)
    .slice(0, 500)
    .map(inv => ({
      value: inv.id,
      label: `${inv.number || inv.id} · ${fmtMoney(inv.total)}`,
      sublabel: [inv.date ? `Dated ${inv.date}` : null, inv.balance != null ? `Balance ${fmtMoney(inv.balance)}` : null].filter(Boolean).join(" · "),
    }));
}

// Allocation split validation, identical for Add and Edit: each line needs a
// facility + category + positive amount, a 150 Worker Advances line needs a
// staff member (named by line number), the lines must sum to the check amount
// (within a cent), and refund lines must use income categories. Returns an error
// string or null.
function validateAllocationSplit({ allocations, amountNum, isRefund, gridCategories, isCompanyLevel = false }) {
  for (const a of allocations) {
    if (lineMissingFacility(a, isCompanyLevel)) return "Every coding line needs a facility";
    if (!a.expense_category_id) return "Every coding line needs a category";
    if (!(Number(a.amount) > 0)) return "Every coding line needs a positive amount";
  }
  // HARD BLOCK: an advance with nobody attached is money nobody owes back.
  const advanceError = workerAdvanceStaffError(gridCategories, allocations);
  if (advanceError) return advanceError;
  const totalAllocated = allocations.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const remaining = Math.round((amountNum - totalAllocated) * 100) / 100;
  if (Math.abs(remaining) > 0.01) {
    return remaining > 0
      ? `Coding is ${fmtMoney(remaining)} under the check amount`
      : `Coding is ${fmtMoney(Math.abs(remaining))} over the check amount`;
  }
  if (isRefund) {
    const badCat = allocations.find(a => {
      const c = gridCategories.find(gc => gc.id === a.expense_category_id);
      return !c || accountTypeOf(c) !== "income";
    });
    if (badCat) return "Refund lines must use an income/refund category";
  }
  return null;
}

// Payee routing shared by Add and Edit. Vendors (a payment, or a vendor chosen as
// refund payee) use vendor_id. Non-vendor refund payees (payer alias / resident /
// billing contact) have no FK column on check_register, so their name rides in
// memo. On Edit re-save we strip an existing "Refund to <label>" prefix first so
// re-saving an already-encoded refund memo never double-prefixes it.
function routeCheckPayee({ isRefund, refundPayeeValue, refundPayeeLabel, vendorId, memo }) {
  let vendor_id;
  let outMemo = memo?.trim() || "";
  if (isRefund) {
    const [kind, id] = String(refundPayeeValue || "").split(":");
    if (kind === "vendor") {
      vendor_id = id;
    } else if (kind) {
      vendor_id = undefined;
      const label = refundPayeeLabel || "Refund payee";
      const prefixFull = `Refund to ${label} — `;
      const prefixBare = `Refund to ${label}`;
      if (outMemo.startsWith(prefixFull)) outMemo = outMemo.slice(prefixFull.length);
      else if (outMemo === prefixBare) outMemo = "";
      outMemo = outMemo ? `Refund to ${label} — ${outMemo}` : `Refund to ${label}`;
    } else {
      // Refund with no reconstructable payee pick (a legacy non-vendor refund
      // whose payee lives only in memo) — leave the memo verbatim.
      vendor_id = undefined;
    }
  } else {
    vendor_id = vendorId;
  }
  return { vendor_id, memo: outMemo };
}

/**
 * Payment/Refund type toggle. Same control PR 2 added to Add Check; Edit prefills
 * `value` from the check's stored check_type.
 */
function CheckTypeToggle({ value, onChange }) {
  return (
    <div>
      <label className="text-sm font-medium">Type</label>
      <div className="mt-1 inline-flex rounded-md border p-0.5 bg-muted/40">
        {[["payment", "Payment"], ["refund", "Refund"]].map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => onChange(val)}
            className={`px-4 py-1.5 text-sm rounded-[5px] transition-colors ${
              value === val ? "bg-background shadow-sm font-medium" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Payee field — vendor picker for a payment, refund-payee union combo for a
 * refund. Shared verbatim by Add and Edit so both reshape identically on toggle.
 */
function CheckPayeeField({ isRefund, vendors, refundPayeeOptions, vendorId, refundPayeeValue, onVendorChange, onRefundPayeeChange }) {
  return (
    <div>
      <label className="text-sm font-medium">{isRefund ? "Refund payee *" : "Payee *"}</label>
      <div className="mt-1">
        {isRefund ? (
          <SearchCombo
            options={refundPayeeOptions}
            value={refundPayeeValue}
            onChange={onRefundPayeeChange}
            placeholder="Select payer…"
            searchPlaceholder="Search vendors, payers, residents, contacts…"
          />
        ) : (
          <VendorPicker vendors={vendors} value={vendorId} onChange={onVendorChange} />
        )}
      </div>
      {isRefund && (
        <p className="text-[11px] text-muted-foreground mt-1">
          Vendors, payers/insurers, residents, and billing contacts. Non-vendor payers are recorded in the memo.
        </p>
      )}
    </div>
  );
}

/**
 * Optional invoice link (refund only), constrained to the check's LLC. Shared by
 * Add and Edit.
 */
function InvoiceLinkField({ invoiceOptions, value, onChange, derivedLlc }) {
  return (
    <div>
      <label className="text-sm font-medium">Link to invoice (optional)</label>
      <div className="mt-1 flex items-center gap-2">
        <div className="flex-1">
          <SearchCombo
            options={invoiceOptions}
            value={value}
            onChange={onChange}
            placeholder={derivedLlc ? "Select invoice…" : "Pick a bank account first"}
            searchPlaceholder="Search invoice #…"
            disabled={!derivedLlc}
          />
        </div>
        {value && (
          <Button variant="ghost" size="sm" className="h-8" onClick={() => onChange("")}>Clear</Button>
        )}
      </div>
    </div>
  );
}

/**
 * The multi-row allocation split grid PR 2 built: per-row facility + category +
 * optional resident + amount + notes (CheckAllocationRow), an Add-line button, and
 * a running Remaining/Balanced footer against the check amount. Controlled — the
 * parent owns `allocations`. Shared verbatim by Add and Edit so the split behaves
 * identically in both. `facilities` is already constrained to the check's LLC and
 * `categories` already filtered by account_type per the toggle.
 */
function CheckAllocationGrid({ isRefund, derivedLlc, allocations, setAllocations, gridCategories, llcFacilities, companyLabel = null, residents, staff, amountNum }) {
  const totalAllocated = allocations.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const remaining = Math.round((amountNum - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;

  const addRow = () => setAllocations(prev => [...prev, {
    facility_id: "", expense_category_id: "", resident_id: null, staff_id: null,
    amount: remaining > 0 ? remaining : 0, notes: "",
  }]);

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-sm font-medium">Coding — {isRefund ? "income/refund" : "expense"} allocations *</label>
        <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={addRow}>
          <Plus className="w-3 h-3" /> Add line
        </Button>
      </div>
      {!derivedLlc && (
        <p className="text-[11px] text-amber-600 mb-2">Select a bank account to load its LLC's facilities.</p>
      )}
      <div className="space-y-2">
        {allocations.map((a, i) => (
          <CheckAllocationRow
            key={i}
            alloc={a}
            categories={gridCategories}
            facilities={llcFacilities}
            companyLabel={companyLabel}
            residents={residents}
            staff={staff}
            onChange={updated => setAllocations(prev => prev.map((x, j) => j === i ? updated : x))}
            onRemove={() => setAllocations(prev => prev.filter((_, j) => j !== i))}
            canRemove={allocations.length > 1}
          />
        ))}
      </div>
      <div className={`mt-2 flex items-center justify-between p-2.5 rounded-md text-xs font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
        {balanced ? (
          <span className="flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Balanced</span>
        ) : (
          <span className="flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            {remaining > 0 ? `Remaining ${fmtMoney(remaining)}` : `Over by ${fmtMoney(Math.abs(remaining))}`}
          </span>
        )}
        <span>Check total: {fmtMoney(amountNum)}</span>
      </div>
    </div>
  );
}

/**
 * Add Check / Add Refund. Captures a forward-recorded check AND its coding up
 * front: a Payment/Refund type toggle plus a multi-row allocation split
 * (facility + category + optional resident + amount). Everything is STORED on
 * the check_register row (allocations jsonb, check_type, invoice_id); this PR
 * (2 of 4) does NOT replay the coding onto the bank row or touch clearing — that
 * is PR 4.
 */
function AddCheckDialog({
  open, onOpenChange, bankAccounts, vendors, categories,
  facilities, companyLevelInfo = null, residents, staff = [], payerAliases, billingContacts, invoices,
  existingEntries, bankAccountById, vendorById, canOverridePayrollGuard = false, onCreated,
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  // `saving` state can't stop a second click on its own: setSaving(true) doesn't
  // apply until React re-renders, so two fast clicks can both enter handleSave and
  // fire two creates. This ref flips SYNCHRONOUSLY and is the actual re-entrancy
  // guard; the `saving` state is only what greys the buttons out. The duplicate
  // guard below cannot cover for it either — `existingEntries` has not refetched
  // at that point, so the second click would not see the first click's row.
  const savingRef = useRef(false);
  const [checkType, setCheckType] = useState("payment"); // "payment" | "refund"
  const [form, setForm] = useState({
    bank_account_id: "",
    check_number: "",
    check_date: todayISO(),
    vendor_id: "",        // payment payee
    refund_payee: "",     // refund payee combo value ("kind:id")
    invoice_id: "",       // refund only, optional
    amount: "",
    memo: "",
  });
  const [allocations, setAllocations] = useState([
    { facility_id: "", expense_category_id: "", resident_id: null, staff_id: null, amount: 0, notes: "" },
  ]);
  // Rule 2 — required confirmation. Reset to unchecked whenever the check
  // number, payee, or amount changes (checkVerifyKey), never left to survive
  // a field edit after the operator ticked it.
  const [verified, setVerified] = useState(false);
  // Rule 3 — payroll guard override (Leadership only). Reset with the same
  // triggers as the checkbox above, since a different check needs its own
  // override decision.
  const [payrollOverride, setPayrollOverride] = useState(false);
  const [payrollOverrideReason, setPayrollOverrideReason] = useState("");
  const [laborPeriod, setLaborPeriod] = useState("");

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  const bankAccount = bankAccounts.find(b => b.id === form.bank_account_id);
  const derivedLlc = bankAccount?.llc_id || "";
  const selectedVendor = vendors.find(v => v.id === form.vendor_id);
  const isRefund = checkType === "refund";
  const amountNum = Number(form.amount) || 0;
  // Rule 1 — never auto-filled. Shown as a non-binding hint only; the input's
  // VALUE is never set from this.
  const suggestedNumberHint = useMemo(() => {
    if (!form.bank_account_id) return "";
    return suggestNextCheckNumber(existingEntries.filter(e => e.bank_account_id === form.bank_account_id));
  }, [form.bank_account_id, existingEntries]);

  // Rule 3 — is the current payee a payroll payee (Vendor.staff_id set)?
  const payeeIsPayroll = !isRefund && !!selectedVendor?.staff_id;
  // A worker check goes through record_labor_check unless Leadership overrides.
  const laborMode = payeeIsPayroll && !(canOverridePayrollGuard && payrollOverride);
  const laborPeriodsQ = useQuery({
    queryKey: ["labor-check-periods"],
    queryFn: fetchLaborCheckPeriods,
    enabled: !!open && payeeIsPayroll,
    staleTime: 5 * 60 * 1000,
  });

  // Reset verify + payroll-override state whenever check number, payee, or
  // amount changes (checkVerifyKey — same key logic RecordPaymentDialog uses).
  const verifyKey = checkVerifyKey({
    checkNumber: form.check_number,
    payeeId: isRefund ? form.refund_payee : form.vendor_id,
    amount: amountNum,
  });
  const prevVerifyKey = useRef(verifyKey);
  useEffect(() => {
    if (prevVerifyKey.current !== verifyKey) {
      prevVerifyKey.current = verifyKey;
      setVerified(false);
      setPayrollOverride(false);
      setPayrollOverrideReason("");
    }
  }, [verifyKey]);

  // Rule 4 — non-blocking warning: same check #, amount, payee on a DIFFERENT
  // bank account.
  const differentAccountDupe = useMemo(() => {
    if (!form.bank_account_id || !form.check_number?.trim() || !(amountNum > 0)) return null;
    return findDuplicateCheckDifferentAccount(existingEntries, {
      bankAccountId: form.bank_account_id,
      checkNumber: form.check_number,
      amount: amountNum,
      vendorId: isRefund ? null : form.vendor_id,
      memo: form.memo,
    });
  }, [existingEntries, form.bank_account_id, form.check_number, amountNum, form.vendor_id, form.memo, isRefund]);

  // Shared coding vocabularies (see the helpers above CheckTypeToggle) — identical
  // to what Edit uses, so Add and Edit stay in lockstep.
  const isCompanyLevel = !!(derivedLlc && companyLevelInfo?.isCompanyLevel(derivedLlc));
  const companyLabel = isCompanyLevel ? companyLevelInfo.label(derivedLlc) : null;
  const llcFacilities = useMemo(() => buildLlcFacilities(facilities, derivedLlc, isCompanyLevel), [facilities, derivedLlc, isCompanyLevel]);
  const gridCategories = useMemo(() => buildGridCategories(categories, isRefund), [categories, isRefund]);
  const refundCategory970 = useMemo(() => find970Category(gridCategories), [gridCategories]);
  const refundPayeeOptions = useMemo(
    () => buildRefundPayeeOptions({ vendors, payerAliases, residents, billingContacts }),
    [vendors, payerAliases, residents, billingContacts]
  );
  const selectedRefundPayee = refundPayeeOptions.find(o => o.value === form.refund_payee) || null;
  const invoiceOptions = useMemo(() => buildInvoiceOptions(invoices, derivedLlc), [invoices, derivedLlc]);

  // Rule 1 — check numbers are NEVER auto-filled into the field. The field
  // starts and stays blank until the operator types it (suggestedNumberHint
  // above is shown only as a non-binding placeholder/hint).

  // Pre-fill the single default row's category from Vendor.default_expense_category_id
  // (payment mode only, single-row, still-empty category).
  useEffect(() => {
    if (isRefund) return;
    if (selectedVendor?.default_expense_category_id && allocations.length === 1 && !allocations[0].expense_category_id) {
      setAllocations(prev => prev.map((a, i) => i === 0 ? { ...a, expense_category_id: selectedVendor.default_expense_category_id } : a));
    }
  }, [form.vendor_id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the single default row's amount synced to the check amount, so a simple
  // one-category check needs no manual per-row amount entry.
  useEffect(() => {
    if (allocations.length === 1) {
      setAllocations(prev => prev.map((a, i) => i === 0 ? { ...a, amount: amountNum } : a));
    }
  }, [form.amount]); // eslint-disable-line react-hooks/exhaustive-deps

  // Changing bank account changes the LLC → clear facility picks no longer in it.
  useEffect(() => {
    setAllocations(prev => prev.map(a =>
      a.facility_id && !llcFacilities.some(f => f.id === a.facility_id) ? { ...a, facility_id: "" } : a
    ));
  }, [derivedLlc]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toggling type flips the category vocabulary → drop now-invalid category picks
  // and default a refund's first row to 970 (Customer Refunds & Allowances).
  useEffect(() => {
    setAllocations(prev => prev.map((a, i) => {
      const stillValid = a.expense_category_id && gridCategories.some(c => c.id === a.expense_category_id);
      let expense_category_id = stillValid ? a.expense_category_id : "";
      if (isRefund && i === 0 && !expense_category_id && refundCategory970) {
        expense_category_id = refundCategory970.id;
      }
      return { ...a, expense_category_id };
    }));
  }, [checkType]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    if (savingRef.current) return; // a create is already in flight — swallow the extra click
    if (!form.bank_account_id) return toast({ title: "Bank account is required", variant: "destructive" });
    if (!derivedLlc) return toast({ title: "Selected bank account has no LLC — cannot record check", variant: "destructive" });
    if (!form.check_number?.trim()) return toast({ title: "Check number is required", variant: "destructive" });
    if (!form.check_date) return toast({ title: "Check date is required", variant: "destructive" });
    if (!isRefund && !form.vendor_id) return toast({ title: "Payee (vendor) is required", variant: "destructive" });
    if (isRefund && !form.refund_payee) return toast({ title: "Refund payee is required", variant: "destructive" });
    if (!(amountNum > 0)) return toast({ title: "Amount must be a positive number", variant: "destructive" });
    if (!verified) return toast({ title: "Verify the check against the physical check first", variant: "destructive" });

    // Rule 3 — a worker's check is their payout. It is saved by the database
    // (record_labor_check), which codes it to 320, records the payout and
    // refuses any amount that is not the checks-to-cut list's. A dry run goes
    // first, so a refusal is shown before anything is written.
    if (laborMode) {
      const period = (laborPeriodsQ.data || []).find(p => periodKey(p) === laborPeriod);
      if (!period) return toast({ title: "Pick the pay period this check pays", variant: "destructive" });
      const args = {
        vendorId: form.vendor_id,
        bankAccountId: form.bank_account_id,
        checkNumber: form.check_number.trim(),
        checkDate: form.check_date,
        amount: Math.round(amountNum * 100) / 100,
        periodStart: period.period_start,
        periodEnd: period.period_end,
      };
      savingRef.current = true;
      setSaving(true);
      try {
        const preview = await recordLaborCheck({ ...args, dryRun: true });
        if (!preview.ok) return toast({ title: "Payout check not saved", description: preview.error, variant: "destructive" });
        const done = await recordLaborCheck({ ...args, dryRun: false });
        if (!done.ok) return toast({ title: "Payout check not saved", description: done.error, variant: "destructive" });
        toast({
          title: `Check #${done.check_number} logged as ${done.worker}'s payout`,
          description: `${fmtMoney(done.amount)} from ${done.llc_name || done.llc_id}. Memo: ${done.memo}`,
        });
        onCreated?.();
        onOpenChange(false);
      } catch (err) {
        toast({ title: "Save failed", description: err.message, variant: "destructive" });
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
      return;
    }
    if (payeeIsPayroll && canOverridePayrollGuard && !payrollOverrideReason.trim()) {
      return toast({ title: "A reason is required to override the payroll guard", variant: "destructive" });
    }

    // 320 Contract Labor needs a worker as the payee, so the payment reaches
    // that worker's 1099 (owner rule 2026-12-30).
    const laborPayeeError = contractLaborPayeeError({ allocations, gridCategories, vendor: selectedVendor, isRefund });
    if (laborPayeeError) return toast({ title: laborPayeeError, variant: "destructive" });

    // Allocation split validation (shared with Edit): facility + category +
    // positive amount per line, lines sum to the check amount, refund lines income.
    const allocError = validateAllocationSplit({ allocations, amountNum, isRefund, gridCategories, isCompanyLevel });
    if (allocError) return toast({ title: allocError, variant: "destructive" });

    // HARD BLOCK on a duplicate check number for this bank account. This is not a
    // confirm-and-continue: a check number is unique per account by definition, so
    // there is no legitimate "yes, record it anyway". Name the existing check in the
    // toast so the operator can tell a fat-fingered number from a double-submit.
    // (Two identical $6,000 checks were once recorded 29 seconds apart with nothing
    // warning.) Voiding the existing check frees the number; the same number on a
    // DIFFERENT account is untouched.
    const dupe = findDuplicateCheck(existingEntries, {
      bankAccountId: form.bank_account_id,
      checkNumber: form.check_number,
    });
    if (dupe) {
      const dupeVendor = vendors.find(v => v.id === dupe.vendor_id);
      // Non-vendor refund payees have no FK — their name lives in memo (routeCheckPayee).
      const dupePayee = dupeVendor?.display_name || dupeVendor?.legal_name || dupe.memo?.trim() || "Unknown payee";
      const dupeDate = dupe.check_date ? format(parseISO(dupe.check_date), "MMM d, yyyy") : "no date";
      return toast({
        title: `Check #${String(dupe.check_number).trim()} already exists on ${bankAccount?.account_name || "this account"}`,
        description: `${dupePayee} · ${fmtMoney(dupe.amount)} · dated ${dupeDate}. Void the existing check first, or use a different number.`,
        variant: "destructive",
      });
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const me = await base44.auth.me().catch(() => null);

      // Payee routing (shared with Edit): vendors use vendor_id; non-vendor refund
      // payees have no FK column, so their name rides in memo.
      let { vendor_id, memo } = routeCheckPayee({
        isRefund,
        refundPayeeValue: form.refund_payee,
        refundPayeeLabel: selectedRefundPayee?.label,
        vendorId: form.vendor_id,
        memo: form.memo,
      });

      // Rule 3 audit trail — the override reason is persisted onto the memo,
      // the same pattern RecordPaymentDialog uses for loanSkipReason.
      if (payeeIsPayroll && canOverridePayrollGuard && payrollOverride && payrollOverrideReason.trim()) {
        const overrideNote = `[Payroll guard override] ${payrollOverrideReason.trim()}`;
        memo = memo ? `${memo} — ${overrideNote}` : overrideNote;
      }

      const cleanAllocations = allocations.map(a => ({
        facility_id: facilityIdToStore(a.facility_id),
        expense_category_id: a.expense_category_id,
        resident_id: a.resident_id || null,
        staff_id: a.staff_id || null,
        amount: Number(a.amount) || 0,
        notes: a.notes?.trim() || "",
      }));

      const payload = {
        check_number: form.check_number.trim(),
        bank_account_id: form.bank_account_id,
        llc_id: derivedLlc,
        vendor_id: vendor_id || undefined,
        // Back-compat single-category display: the first allocation's category.
        category_id: cleanAllocations[0]?.expense_category_id || undefined,
        amount: amountNum,
        check_date: form.check_date,
        memo: memo || undefined,
        status: "outstanding",
        check_type: checkType,
        allocations: cleanAllocations,
        invoice_id: isRefund && form.invoice_id ? form.invoice_id : undefined,
        created_at: new Date().toISOString(),
        created_by_user_id: me?.id || undefined,
      };
      await base44.entities.CheckRegister.create(payload);
      toast({ title: `${isRefund ? "Refund" : "Check"} #${payload.check_number} recorded` });
      onCreated?.();
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    // Ignore ESC / overlay-click dismissal while a create is in flight, so the
    // dialog can't be torn down mid-write.
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add {isRefund ? "Refund" : "Check"}</DialogTitle>
          <DialogDescription>Forward-record a check with its coding. Status starts as Outstanding.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <CheckTypeToggle value={checkType} onChange={setCheckType} />

          <div>
            <label className="text-sm font-medium">Bank Account *</label>
            <Select value={form.bank_account_id} onValueChange={(v) => set("bank_account_id", v)}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select account…" /></SelectTrigger>
              <SelectContent>
                {bankAccounts
                  .filter(b => b.active !== false)
                  .map(b => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.account_name} {b.last_four ? `••${b.last_four}` : ""}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {derivedLlc && (
              <div className="mt-1.5">
                <Badge variant="outline" className="text-[10px] font-mono">LLC: {derivedLlc}</Badge>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Check # *</label>
              <Input
                value={form.check_number}
                onChange={(e) => set("check_number", e.target.value)}
                className="mt-1 font-mono"
                placeholder={suggestedNumberHint ? `e.g. ${suggestedNumberHint}` : "e.g. 4113"}
              />
              {suggestedNumberHint && !form.check_number && (
                <p className="text-[11px] text-muted-foreground mt-1">
                  Next on this account is likely #{suggestedNumberHint} — verify against the physical check before typing it.
                </p>
              )}
              {checkNumberOutOfRange(
                form.check_number,
                existingEntries.filter(e => e.bank_account_id === form.bank_account_id)
              ) && (
                <p className="mt-1 text-xs text-amber-600">
                  This number doesn't match recent checks from this account. Confirm it's the right checkbook.
                </p>
              )}
            </div>
            <div>
              <label className="text-sm font-medium">Date *</label>
              <Input
                type="date"
                value={form.check_date}
                onChange={(e) => set("check_date", e.target.value)}
                className="mt-1"
              />
            </div>
          </div>

          <CheckPayeeField
            isRefund={isRefund}
            vendors={vendors}
            refundPayeeOptions={refundPayeeOptions}
            vendorId={form.vendor_id}
            refundPayeeValue={form.refund_payee}
            onVendorChange={(id) => set("vendor_id", id)}
            onRefundPayeeChange={(v) => set("refund_payee", v)}
          />

          {laborMode && (
            <LaborPayoutPanel
              periods={laborPeriodsQ.data}
              loading={laborPeriodsQ.isLoading}
              error={laborPeriodsQ.error ? "Could not load pay periods. You may not have access to log payout checks." : null}
              value={laborPeriod}
              onChange={setLaborPeriod}
            />
          )}

          {payeeIsPayroll && canOverridePayrollGuard && (
            <PayrollGuardBanner
              canOverride={canOverridePayrollGuard}
              overrideChecked={payrollOverride}
              onOverrideChange={setPayrollOverride}
              overrideReason={payrollOverrideReason}
              onReasonChange={setPayrollOverrideReason}
            />
          )}

          {isRefund && (
            <InvoiceLinkField
              invoiceOptions={invoiceOptions}
              value={form.invoice_id}
              onChange={(v) => set("invoice_id", v)}
              derivedLlc={derivedLlc}
            />
          )}

          <div>
            <label className="text-sm font-medium">Amount *</label>
            <Input
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => set("amount", e.target.value)}
              className="mt-1"
              placeholder="0.00"
            />
          </div>

          {!laborMode && (
            <CheckAllocationGrid
              isRefund={isRefund}
              derivedLlc={derivedLlc}
              allocations={allocations}
              setAllocations={setAllocations}
              gridCategories={gridCategories}
              llcFacilities={llcFacilities}
              companyLabel={companyLabel}
              residents={residents}
              staff={staff}
              amountNum={amountNum}
            />
          )}

          {!laborMode && (
            <div>
              <label className="text-sm font-medium">Memo</label>
              <Input
                value={form.memo}
                onChange={(e) => set("memo", e.target.value)}
                className="mt-1"
                placeholder="Optional"
              />
            </div>
          )}
          {laborMode && laborPeriod && (
            <p className="text-xs text-muted-foreground">
              Memo will read "Pay period {formatPayPeriod((laborPeriodsQ.data || []).find(p => periodKey(p) === laborPeriod))}".
            </p>
          )}

          <DifferentAccountDuplicateWarning
            dupe={differentAccountDupe}
            bankAccountById={bankAccountById || {}}
            vendorById={vendorById || {}}
          />

          <VerifyPhysicalCheckField checked={verified} onChange={setVerified} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button
            onClick={handleSave}
            disabled={saving || !verified || (laborMode && !laborPeriod)}
          >
            {saving ? "Saving…" : laborMode ? "Log payout check" : `Create ${isRefund ? "Refund" : "Check"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Seed the Edit grid from a check's stored coding. A PR-2-era / PR-3-edited check
// carries an `allocations` jsonb array → load it verbatim. A LEGACY check (created
// before PR 2: single category_id, no split) has null allocations → seed ONE row
// migrating it into the split model. Legacy checks store no facility, so the row's
// facility starts blank and the operator must pick one before saving.
function seedEditAllocations(entry) {
  if (Array.isArray(entry.allocations) && entry.allocations.length > 0) {
    return entry.allocations.map(a => ({
      facility_id: a.facility_id || "",
      expense_category_id: a.expense_category_id || "",
      resident_id: a.resident_id || null,
      staff_id: a.staff_id || null,
      amount: Number(a.amount) || 0,
      notes: a.notes || "",
    }));
  }
  return [{
    facility_id: "",
    expense_category_id: entry.category_id || "",
    resident_id: null,
    staff_id: null,
    amount: Number(entry.amount) || 0,
    notes: "",
  }];
}

/**
 * Edit an existing check_register row. PR 3 brings PR 2's Payment/Refund type
 * toggle + multi-row allocation split into Edit (via the SAME shared components),
 * so a split check's type, coding, and refund linkage can be corrected after
 * creation. Prefills the toggle from check_type and the grid from stored
 * allocations (or migrates a legacy single-category check into one row).
 *
 * Still a PURE check_register update — PR 3 captures + stores only. It never
 * touches the matched bank_transaction or replays coding (that is PR 4).
 * check_number + bank_account_id form the clearing match key, so they stay LOCKED
 * once a check is cleared or otherwise reconciled to a bank debit (#335's rule);
 * the total amount is likewise locked on a reconciled check so an edit can't break
 * the match. Category/allocation edits remain allowed on reconciled checks.
 */
function EditCheckDialog({
  entry, open, onOpenChange, bankAccounts, vendors, categories,
  facilities, companyLevelInfo = null, residents, staff = [], payerAliases, billingContacts, invoices,
  existingEntries = [], bankAccountById, vendorById, onSaved,
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [checkType, setCheckType] = useState(entry.check_type === "refund" ? "refund" : "payment");
  const [form, setForm] = useState({
    bank_account_id: entry.bank_account_id || "",
    check_number: entry.check_number || "",
    check_date: entry.check_date || todayISO(),
    vendor_id: entry.vendor_id || "",
    // Vendor refunds reconstruct the payee combo; non-vendor refunds (payee only in
    // memo) can't be reconstructed, so leave blank and preserve the memo on save.
    refund_payee: entry.check_type === "refund" && entry.vendor_id ? `vendor:${entry.vendor_id}` : "",
    invoice_id: entry.invoice_id || "",
    amount: entry.amount != null ? String(entry.amount) : "",
    memo: entry.memo || "",
  });
  const [allocations, setAllocations] = useState(() => seedEditAllocations(entry));
  // Rule 2 — required confirmation, reset on any edit to check #, payee, or
  // amount (checkVerifyKey). Always starts unchecked on open: an existing
  // check being edited still needs a fresh look against the physical check.
  const [verified, setVerified] = useState(false);

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  const isRefund = checkType === "refund";
  const isCleared = entry.status === "cleared";
  // A check is reconciled once it's linked to a bank debit. clearCheck stamps
  // matched_bank_transaction_id; guard the #335-style fields defensively too.
  const isReconciled = !!(entry.matched_bank_transaction_id || entry.bank_transaction_id || entry.check_group_id);
  const keyLocked = isCleared || isReconciled;   // check # + bank account (clearing match key)
  const amountLocked = isReconciled;             // total amount (would break the match)

  const bankAccount = bankAccounts.find(b => b.id === form.bank_account_id);
  const derivedLlc = bankAccount?.llc_id || entry.llc_id || "";
  const amountNum = Number(form.amount) || 0;

  // Shared coding vocabularies — the exact helpers Add uses, so Edit's grid and
  // toggle behave identically.
  const isCompanyLevel = !!(derivedLlc && companyLevelInfo?.isCompanyLevel(derivedLlc));
  const companyLabel = isCompanyLevel ? companyLevelInfo.label(derivedLlc) : null;
  const llcFacilities = useMemo(() => buildLlcFacilities(facilities, derivedLlc, isCompanyLevel), [facilities, derivedLlc, isCompanyLevel]);
  const gridCategories = useMemo(() => buildGridCategories(categories, isRefund), [categories, isRefund]);
  const refundCategory970 = useMemo(() => find970Category(gridCategories), [gridCategories]);
  const refundPayeeOptions = useMemo(
    () => buildRefundPayeeOptions({ vendors, payerAliases, residents, billingContacts }),
    [vendors, payerAliases, residents, billingContacts]
  );
  const selectedRefundPayee = refundPayeeOptions.find(o => o.value === form.refund_payee) || null;
  const invoiceOptions = useMemo(() => buildInvoiceOptions(invoices, derivedLlc), [invoices, derivedLlc]);

  // Rule 2 — reset the verify checkbox whenever check #, payee, or amount changes.
  const verifyKey = checkVerifyKey({
    checkNumber: form.check_number,
    payeeId: isRefund ? form.refund_payee : form.vendor_id,
    amount: amountNum,
  });
  const prevVerifyKey = useRef(verifyKey);
  useEffect(() => {
    if (prevVerifyKey.current !== verifyKey) {
      prevVerifyKey.current = verifyKey;
      setVerified(false);
    }
  }, [verifyKey]);

  // Rule 4 — non-blocking warning: same check #, amount, payee on a DIFFERENT
  // bank account.
  const differentAccountDupe = useMemo(() => {
    if (!form.bank_account_id || !form.check_number?.trim() || !(amountNum > 0)) return null;
    return findDuplicateCheckDifferentAccount(existingEntries, {
      bankAccountId: form.bank_account_id,
      checkNumber: form.check_number,
      amount: amountNum,
      vendorId: isRefund ? null : form.vendor_id,
      memo: form.memo,
      excludeEntryId: entry.id,
    });
  }, [existingEntries, form.bank_account_id, form.check_number, amountNum, form.vendor_id, form.memo, isRefund, entry.id]);

  // Reactive cleanups mirror Add, but skip the initial render so a freshly
  // prefilled split isn't disturbed on open (a legacy row's category might be
  // inactive, and its facility is intentionally blank).
  const firstLlc = useRef(true);
  const firstToggle = useRef(true);

  // Keep a single row's amount synced to the check amount (mirrors Add); inert once
  // the amount is locked (reconciled check).
  useEffect(() => {
    if (allocations.length === 1) {
      setAllocations(prev => prev.map((a, i) => i === 0 ? { ...a, amount: amountNum } : a));
    }
  }, [form.amount]); // eslint-disable-line react-hooks/exhaustive-deps

  // Changing bank account changes the LLC → drop facility picks no longer in it.
  useEffect(() => {
    if (firstLlc.current) { firstLlc.current = false; return; }
    setAllocations(prev => prev.map(a =>
      a.facility_id && !llcFacilities.some(f => f.id === a.facility_id) ? { ...a, facility_id: "" } : a
    ));
  }, [derivedLlc]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toggling type flips the category vocabulary → drop now-invalid category picks
  // and default a refund's first row to 970.
  useEffect(() => {
    if (firstToggle.current) { firstToggle.current = false; return; }
    setAllocations(prev => prev.map((a, i) => {
      const stillValid = a.expense_category_id && gridCategories.some(c => c.id === a.expense_category_id);
      let expense_category_id = stillValid ? a.expense_category_id : "";
      if (isRefund && i === 0 && !expense_category_id && refundCategory970) {
        expense_category_id = refundCategory970.id;
      }
      return { ...a, expense_category_id };
    }));
  }, [checkType]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    const amt = Number(form.amount);
    if (!(amt > 0)) return toast({ title: "Amount must be a positive number", variant: "destructive" });
    if (!form.check_date) return toast({ title: "Check date is required", variant: "destructive" });
    if (isRefund) {
      // Require a payee unless one already exists (a legacy non-vendor refund keeps
      // its payee in memo and can't be reconstructed into the combo).
      const hadRefundPayee = entry.check_type === "refund" && (entry.vendor_id || entry.memo);
      if (!form.refund_payee && !hadRefundPayee) return toast({ title: "Refund payee is required", variant: "destructive" });
    } else if (!form.vendor_id) {
      return toast({ title: "Payee is required", variant: "destructive" });
    }
    // Check # + bank account are only editable while the clearing match key is unlocked.
    if (!keyLocked) {
      if (!form.check_number?.trim()) return toast({ title: "Check number is required", variant: "destructive" });
      if (!form.bank_account_id) return toast({ title: "Bank account is required", variant: "destructive" });
    }
    if (!derivedLlc) return toast({ title: "This check has no LLC — cannot save", variant: "destructive" });
    if (!verified) return toast({ title: "Verify the check against the physical check first", variant: "destructive" });

    // Allocation split validation (shared with Add): facility + category + positive
    // amount per line, lines sum to the check amount, refund lines income.
    const allocError = validateAllocationSplit({ allocations, amountNum: amt, isRefund, gridCategories, isCompanyLevel });
    if (allocError) return toast({ title: allocError, variant: "destructive" });

    setSaving(true);
    try {
      // Payee routing (shared with Add). For a refund with a reconstructed payee we
      // re-route; for a legacy non-vendor refund left un-repicked, preserve the
      // existing payee identity and keep the memo verbatim.
      let vendor_id;
      let memo;
      if (isRefund && form.refund_payee) {
        const routed = routeCheckPayee({
          isRefund: true,
          refundPayeeValue: form.refund_payee,
          refundPayeeLabel: selectedRefundPayee?.label,
          memo: form.memo,
        });
        vendor_id = routed.vendor_id;
        memo = routed.memo;
      } else if (isRefund) {
        vendor_id = entry.vendor_id || undefined;
        memo = form.memo?.trim() || "";
      } else {
        vendor_id = form.vendor_id;
        memo = form.memo?.trim() || "";
      }

      const cleanAllocations = allocations.map(a => ({
        facility_id: facilityIdToStore(a.facility_id),
        expense_category_id: a.expense_category_id,
        resident_id: a.resident_id || null,
        staff_id: a.staff_id || null,
        amount: Number(a.amount) || 0,
        notes: a.notes?.trim() || "",
      }));

      const patch = {
        // null (not undefined) actively clears vendor_id when a payment becomes a
        // non-vendor refund; check_register has no default-to-existing mapWrite.
        vendor_id: vendor_id || null,
        // A worker payout check keeps its own type ("contractor"); the dialog's
        // toggle only knows payment / refund, and the database refuses a change.
        check_type: (entry.check_type === "payment" || entry.check_type === "refund") ? checkType : entry.check_type,
        allocations: cleanAllocations,
        // Keep category_id synced to the first allocation for back-compat display.
        category_id: cleanAllocations[0]?.expense_category_id || null,
        amount: amt,
        check_date: form.check_date,
        memo: memo || undefined,
        // Refund link is refund-only; null clears a stale link (e.g. refund→payment).
        invoice_id: isRefund && form.invoice_id ? form.invoice_id : null,
      };
      // Only an unreconciled check may change the clearing match key; re-derive llc_id.
      if (!keyLocked) {
        patch.check_number = form.check_number.trim();
        patch.bank_account_id = form.bank_account_id;
        patch.llc_id = derivedLlc;
      }
      await base44.entities.CheckRegister.update(entry.id, patch);
      toast({ title: `${isRefund ? "Refund" : "Check"} #${entry.check_number} updated` });
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit {isRefund ? "Refund" : "Check"} #{entry.check_number}</DialogTitle>
          <DialogDescription>Correct this check's type, coding, and details. Clearing status is unaffected.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <CheckTypeToggle value={checkType} onChange={setCheckType} />

          <div>
            <label className="text-sm font-medium">Bank Account *</label>
            {keyLocked ? (
              <div className="mt-1 flex items-center h-10 px-3 rounded-md border bg-muted/50 text-sm">
                {bankAccount
                  ? <>{bankAccount.account_name} {bankAccount.last_four ? `••${bankAccount.last_four}` : ""}</>
                  : "—"}
              </div>
            ) : (
              <Select value={form.bank_account_id} onValueChange={(v) => set("bank_account_id", v)}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select account…" /></SelectTrigger>
                <SelectContent>
                  {bankAccounts
                    .filter(b => b.active !== false)
                    .map(b => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.account_name} {b.last_four ? `••${b.last_four}` : ""}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            )}
            {derivedLlc && (
              <div className="mt-1.5">
                <Badge variant="outline" className="text-[10px] font-mono">LLC: {derivedLlc}</Badge>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Check # *</label>
              {keyLocked ? (
                <div className="mt-1 flex items-center h-10 px-3 rounded-md border bg-muted/50 text-sm font-mono">
                  {entry.check_number || "—"}
                </div>
              ) : (
                <Input
                  value={form.check_number}
                  onChange={(e) => set("check_number", e.target.value)}
                  className="mt-1 font-mono"
                  placeholder="e.g. 4113"
                />
              )}
            </div>
            <div>
              <label className="text-sm font-medium">Date *</label>
              <Input
                type="date"
                value={form.check_date}
                onChange={(e) => set("check_date", e.target.value)}
                className="mt-1"
              />
            </div>
          </div>

          {keyLocked && (
            <p className="text-xs text-muted-foreground -mt-2">
              {amountLocked
                ? "Check #, bank account, and amount are locked on a reconciled check."
                : "Check # and bank account are locked on a cleared check."}{" "}
              You can still fix its type and coding.
            </p>
          )}

          <CheckPayeeField
            isRefund={isRefund}
            vendors={vendors}
            refundPayeeOptions={refundPayeeOptions}
            vendorId={form.vendor_id}
            refundPayeeValue={form.refund_payee}
            onVendorChange={(id) => set("vendor_id", id)}
            onRefundPayeeChange={(v) => set("refund_payee", v)}
          />

          {isRefund && (
            <InvoiceLinkField
              invoiceOptions={invoiceOptions}
              value={form.invoice_id}
              onChange={(v) => set("invoice_id", v)}
              derivedLlc={derivedLlc}
            />
          )}

          <div>
            <label className="text-sm font-medium">Amount *</label>
            {amountLocked ? (
              <div className="mt-1 flex items-center h-10 px-3 rounded-md border bg-muted/50 text-sm">
                {fmtMoney(entry.amount)}
              </div>
            ) : (
              <Input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => set("amount", e.target.value)}
                className="mt-1"
                placeholder="0.00"
              />
            )}
          </div>

          <CheckAllocationGrid
            isRefund={isRefund}
            derivedLlc={derivedLlc}
            allocations={allocations}
            setAllocations={setAllocations}
            gridCategories={gridCategories}
            llcFacilities={llcFacilities}
            companyLabel={companyLabel}
            residents={residents}
            staff={staff}
            amountNum={amountNum}
          />

          <div>
            <label className="text-sm font-medium">Memo</label>
            <Input
              value={form.memo}
              onChange={(e) => set("memo", e.target.value)}
              className="mt-1"
              placeholder="Optional"
            />
          </div>

          <DifferentAccountDuplicateWarning
            dupe={differentAccountDupe}
            bankAccountById={bankAccountById || {}}
            vendorById={vendorById || {}}
          />

          <VerifyPhysicalCheckField checked={verified} onChange={setVerified} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving || !verified}>{saving ? "Saving…" : "Save Changes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VoidDialog({ entry, vendorById, onClose, onVoided }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const handleVoid = async () => {
    if (!reason.trim()) return toast({ title: "Reason is required", variant: "destructive" });
    setSaving(true);
    try {
      await base44.entities.CheckRegister.update(entry.id, {
        status: "void",
        voided_at: new Date().toISOString(),
        voided_reason: reason.trim(),
      });
      toast({ title: `Check #${entry.check_number} voided` });
      onVoided?.();
      onClose();
    } catch (err) {
      toast({ title: "Void failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const v = vendorById[entry.vendor_id];
  return (
    <Dialog open={!!entry} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Void Check #{entry.check_number}</DialogTitle>
          <DialogDescription>
            {v?.display_name || ""} · {fmtMoney(entry.amount)} · {entry.check_date ? format(parseISO(entry.check_date), "MMM d, yyyy") : ""}
          </DialogDescription>
        </DialogHeader>
        <div>
          <label className="text-sm font-medium">Reason *</label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full mt-1 h-20 border rounded-md p-2 text-sm"
            placeholder="Why is this check being voided?"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="destructive" onClick={handleVoid} disabled={saving || !reason.trim()}>
            {saving ? "Voiding…" : "Confirm Void"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
