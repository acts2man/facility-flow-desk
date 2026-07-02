import React, { useState, useMemo, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  Plus, RefreshCw, Search, ShieldAlert, AlertCircle, Ban, ChevronDown,
  Link2, CheckCircle2, AlertTriangle, ArrowRight, Pencil,
} from "lucide-react";
import { findCheckClearingMatches, clearCheck, findNullCheckCandidates, stampAndClear } from "@/lib/checkClearingMatch";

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
  return new Date().toISOString().slice(0, 10);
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
    queryFn: () => base44.entities.CheckRegister?.list("-check_date", 5000) ?? [],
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
      const all = await base44.entities.Vendor.list("display_name", 5000);
      return all.filter(v => v.is_active !== false);
    },
    enabled: allowed,
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => base44.entities.ExpenseCategory.list("name", 1000),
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
    const q = vendorSearch.trim().toLowerCase();
    return entries.filter(e => {
      if (statusFilter !== "all" && e.status !== statusFilter) return false;
      if (bankAccountFilter !== "all" && e.bank_account_id !== bankAccountFilter) return false;
      if (dateFrom && e.check_date && e.check_date < dateFrom) return false;
      if (dateTo && e.check_date && e.check_date > dateTo) return false;
      if (q) {
        const v = vendorById[e.vendor_id];
        const hay = `${v?.display_name || ""} ${v?.legal_name || ""} ${e.memo || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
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
                placeholder="Search payee or memo…"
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
                  return (
                    <TableRow key={e.id}>
                      <TableCell className="font-mono text-xs">{e.check_number}</TableCell>
                      <TableCell className="text-sm">
                        {e.check_date ? format(parseISO(e.check_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-sm">{v?.display_name || "—"}</div>
                        {e.memo && <div className="text-xs text-muted-foreground">{e.memo}</div>}
                      </TableCell>
                      <TableCell className="text-xs">
                        {b ? <>{b.account_name} {b.last_four ? <span className="font-mono text-muted-foreground">••{b.last_four}</span> : null}</> : "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{e.llc_id || "—"}</TableCell>
                      <TableCell className="text-right text-sm">{fmtMoney(e.amount)}</TableCell>
                      <TableCell className="text-xs">{c?.name || "—"}</TableCell>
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
          existingEntries={entries}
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
        toast({ title: "Check cleared" });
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
    let cleared = 0;
    try {
      // Sequential — keeps the race guard in clearCheck meaningful and avoids
      // hammering the adapter. Each is best-effort; a single failure doesn't
      // abort the batch.
      for (const m of exactMatches) {
        const res = await clearCheck(m.check_register_entry.id, m.bank_transaction.id).catch(() => ({ ok: false }));
        if (res.ok) cleared += 1;
      }
      toast({ title: `Cleared ${cleared} check${cleared === 1 ? "" : "es"}` });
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
            Outstanding checks matched to a cleared bank debit by account + check # + amount. Clearing is status-only — it never codes or reconciles the bank row.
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
        toast({ title: `Paired to check #${check.check_number}` });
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
    let paired = 0;
    try {
      for (const it of exactItems) {
        const cand = it.candidates.find(c => !consumed.has(c.id));
        if (!cand) continue;
        const res = await stampAndClear(it.bank_transaction.id, cand.id, cand.check_number).catch(() => ({ ok: false }));
        if (res.ok) { consumed.add(cand.id); paired += 1; }
      }
      toast({ title: `Paired and cleared ${paired} check${paired === 1 ? "" : "es"}` });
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

function AddCheckDialog({ open, onOpenChange, bankAccounts, vendors, categories, existingEntries, onCreated }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    bank_account_id: "",
    check_number: "",
    check_date: todayISO(),
    vendor_id: "",
    amount: "",
    category_id: "",
    memo: "",
  });

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  const bankAccount = bankAccounts.find(b => b.id === form.bank_account_id);
  const derivedLlc = bankAccount?.llc_id || "";
  const selectedVendor = vendors.find(v => v.id === form.vendor_id);

  // Suggest next check number when a bank account is picked (and field is empty).
  useEffect(() => {
    if (!form.bank_account_id || form.check_number) return;
    const accountEntries = existingEntries.filter(e => e.bank_account_id === form.bank_account_id);
    const next = suggestNextCheckNumber(accountEntries);
    if (next) setForm(prev => ({ ...prev, check_number: next }));
  }, [form.bank_account_id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-fill category from Vendor.default_expense_category_id when picked.
  useEffect(() => {
    if (selectedVendor?.default_expense_category_id && !form.category_id) {
      setForm(prev => ({ ...prev, category_id: selectedVendor.default_expense_category_id }));
    }
  }, [form.vendor_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    if (!form.bank_account_id) return toast({ title: "Bank account is required", variant: "destructive" });
    if (!derivedLlc) return toast({ title: "Selected bank account has no LLC — cannot record check", variant: "destructive" });
    if (!form.check_number?.trim()) return toast({ title: "Check number is required", variant: "destructive" });
    if (!form.check_date) return toast({ title: "Check date is required", variant: "destructive" });
    if (!form.vendor_id) return toast({ title: "Payee is required", variant: "destructive" });
    const amt = Number(form.amount);
    if (!(amt > 0)) return toast({ title: "Amount must be a positive number", variant: "destructive" });

    setSaving(true);
    try {
      const me = await base44.auth.me().catch(() => null);
      const payload = {
        check_number: form.check_number.trim(),
        bank_account_id: form.bank_account_id,
        llc_id: derivedLlc,
        vendor_id: form.vendor_id,
        category_id: form.category_id || undefined,
        amount: amt,
        check_date: form.check_date,
        memo: form.memo?.trim() || undefined,
        status: "outstanding",
        created_at: new Date().toISOString(),
        created_by_user_id: me?.id || undefined,
      };
      await base44.entities.CheckRegister.create(payload);
      toast({ title: `Check #${payload.check_number} recorded` });
      onCreated?.();
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add Check</DialogTitle>
          <DialogDescription>Forward-record a check as you write it. Status starts as Outstanding.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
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
                placeholder="e.g. 4113"
              />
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

          <div>
            <label className="text-sm font-medium">Payee *</label>
            <div className="mt-1">
              <VendorPicker vendors={vendors} value={form.vendor_id} onChange={(id) => set("vendor_id", id)} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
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
            <div>
              <label className="text-sm font-medium">Category</label>
              <Select value={form.category_id || "__none__"} onValueChange={(v) => set("category_id", v === "__none__" ? "" : v)}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">—</SelectItem>
                  {categories.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <label className="text-sm font-medium">Memo</label>
            <Input
              value={form.memo}
              onChange={(e) => set("memo", e.target.value)}
              className="mt-1"
              placeholder="Optional"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving…" : "Create Check"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Edit an existing check_register row. Corrects fields after creation —
 * primarily Category (miscoded checks), plus payee/amount/memo/date, and
 * (outstanding only) check number and bank account.
 *
 * This is a PURE check_register update. Editing a cleared check's category
 * never touches the matched bank_transaction or any allocation — clearing
 * writes category nowhere but the register row (see checkClearingMatch.js).
 * check_number + bank_account_id form the clearing match key, so they're
 * LOCKED once a check is cleared and already linked to a bank debit.
 */
function EditCheckDialog({ entry, open, onOpenChange, bankAccounts, vendors, categories, onSaved }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    bank_account_id: entry.bank_account_id || "",
    check_number: entry.check_number || "",
    check_date: entry.check_date || todayISO(),
    vendor_id: entry.vendor_id || "",
    amount: entry.amount != null ? String(entry.amount) : "",
    category_id: entry.category_id || "",
    memo: entry.memo || "",
  });

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  const isCleared = entry.status === "cleared";
  const bankAccount = bankAccounts.find(b => b.id === form.bank_account_id);
  const derivedLlc = bankAccount?.llc_id || "";

  const handleSave = async () => {
    const amt = Number(form.amount);
    if (!(amt > 0)) return toast({ title: "Amount must be a positive number", variant: "destructive" });
    if (!form.vendor_id) return toast({ title: "Payee is required", variant: "destructive" });
    if (!form.check_date) return toast({ title: "Check date is required", variant: "destructive" });
    // Check # and bank account are only editable on outstanding checks.
    if (!isCleared) {
      if (!form.check_number?.trim()) return toast({ title: "Check number is required", variant: "destructive" });
      if (!form.bank_account_id) return toast({ title: "Bank account is required", variant: "destructive" });
      if (!derivedLlc) return toast({ title: "Selected bank account has no LLC — cannot save", variant: "destructive" });
    }

    setSaving(true);
    try {
      const patch = {
        vendor_id: form.vendor_id,
        category_id: form.category_id || undefined,
        amount: amt,
        check_date: form.check_date,
        memo: form.memo?.trim() || undefined,
      };
      // Only outstanding checks may change the clearing match key; re-derive llc_id.
      if (!isCleared) {
        patch.check_number = form.check_number.trim();
        patch.bank_account_id = form.bank_account_id;
        patch.llc_id = derivedLlc;
      }
      await base44.entities.CheckRegister.update(entry.id, patch);
      toast({ title: `Check #${form.check_number} updated` });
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
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Check #{entry.check_number}</DialogTitle>
          <DialogDescription>Correct this check's details. Clearing status is unaffected.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <label className="text-sm font-medium">Bank Account *</label>
            {isCleared ? (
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
              {isCleared ? (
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

          {isCleared && (
            <p className="text-xs text-muted-foreground -mt-2">
              Check # and bank account are locked on cleared checks.
            </p>
          )}

          <div>
            <label className="text-sm font-medium">Payee *</label>
            <div className="mt-1">
              <VendorPicker vendors={vendors} value={form.vendor_id} onChange={(id) => set("vendor_id", id)} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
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
            <div>
              <label className="text-sm font-medium">Category</label>
              <Select value={form.category_id || "__none__"} onValueChange={(v) => set("category_id", v === "__none__" ? "" : v)}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">—</SelectItem>
                  {categories.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <label className="text-sm font-medium">Memo</label>
            <Input
              value={form.memo}
              onChange={(e) => set("memo", e.target.value)}
              className="mt-1"
              placeholder="Optional"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving…" : "Save Changes"}</Button>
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
