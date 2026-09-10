// Bank reconciliation — the balance-based proof (replaces the old, non-functional
// "mark reconciled / pair" page, which read columns and tables that do not exist
// in Supabase: bank_transaction.reconciled/paired_transaction_id/pairing_type,
// bank_transaction_pairing).
//
// There is NO per-row reconciled tick box and no "Mark Reconciled" button.
// Cleared/dispositioned state DERIVES from work already done — bank_transaction
// .status ('coded' | 'reconciled') — and the money is proven by balances:
//
//     opening + deposits − withdrawals = calculated closing  vs  statement closing
//
// Two figures are shown separately and never conflated (see src/lib/
// bankReconciliation.js): the balance variance (does the money tie out) and the
// dispositioned count (is every row explained). A month closes only when both
// are clean.
//
// The only thing this page WRITES is the new bank_statement_balance table (the
// opening/closing a human enters). It never touches code_transaction,
// reconcile_deposit_to_payments, or any existing write path.

import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import {
  CheckCircle2, AlertTriangle, Calendar, Plus, Pencil, Copy,
  ArrowRight, Info, Activity, ChevronDown, ChevronRight,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useToast } from "@/components/ui/use-toast";
import { useLLC } from "@/components/finance/LLCContext";
import FinanceWrapper from "@/components/finance/FinanceWrapper";
import ScopeSelector from "@/components/finance/ScopeSelector";
import ManualBankTransactionDialog from "@/components/finance/ManualBankTransactionDialog";
import { safeFormat } from "@/lib/financeUtils";
import { todayLA } from "@/lib/dateLA";
import {
  monthlyRollups,
  monthBounds,
  carryForwardOpening,
  fixVarianceGuidance,
  duplicateGroups,
  computeReconciliation,
  filterByDateRange,
} from "@/lib/bankReconciliation";

// Same gate as /bank-import for the manual "add transaction" path.
const MANUAL_ENTRY_ROLES = new Set([
  "app_manager",
  "executive_director",
  "accounting_manager",
  "resident_services_coordinator",
]);

function money(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const NOT_ENTERED = <span className="italic text-muted-foreground">Not yet entered</span>;

// ── Balance entry dialog ─────────────────────────────────────────────────────
// Writes ONE bank_statement_balance row per (bank_account, statement_month).
// Opening pre-fills from the prior month's closing (carry-forward) but the
// operator MUST confirm it — an unconfirmed carry-forward is never saved as
// entered, because a wrong opening propagates silently through every later month.
function BalanceEntryDialog({ open, onClose, bankAccountId, llcId, month, existing, carry, onSaved }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const bounds = monthBounds(month) || { start: "", end: "" };

  const [opening, setOpening] = useState("");
  const [closing, setClosing] = useState("");
  const [periodStart, setPeriodStart] = useState(bounds.start);
  const [periodEnd, setPeriodEnd] = useState(bounds.end);
  const [confirmCarry, setConfirmCarry] = useState(false);

  // The opening is a carry-forward that still needs confirming when: there's no
  // saved opening yet, the field still holds the carried value unchanged, and a
  // prior closing exists to carry.
  const openingIsCarried =
    carry != null &&
    (existing?.opening_balance === null || existing?.opening_balance === undefined) &&
    opening !== "" &&
    Number(opening) === Number(carry.value);

  useEffect(() => {
    if (!open) return;
    const b = monthBounds(month) || { start: "", end: "" };
    setPeriodStart(existing?.period_start || b.start);
    setPeriodEnd(existing?.period_end || b.end);
    setClosing(
      existing?.closing_balance === null || existing?.closing_balance === undefined
        ? ""
        : String(existing.closing_balance)
    );
    if (existing?.opening_balance !== null && existing?.opening_balance !== undefined) {
      setOpening(String(existing.opening_balance));
    } else if (carry != null) {
      setOpening(String(carry.value)); // pre-fill carry-forward, unconfirmed
    } else {
      setOpening("");
    }
    setConfirmCarry(false);
  }, [open, month, existing, carry]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const me = await base44.auth.me().catch(() => null);
      const payload = {
        bank_account_id: bankAccountId,
        llc_id: llcId || null,
        statement_month: month,
        period_start: periodStart || bounds.start,
        period_end: periodEnd || bounds.end,
        opening_balance: opening === "" ? null : Number(opening),
        closing_balance: closing === "" ? null : Number(closing),
        source: "manual",
        captured_at: new Date().toISOString(),
        captured_by: me?.email || me?.id || null,
      };
      if (existing?.id) {
        await base44.entities.BankStatementBalance.update(existing.id, payload);
      } else {
        await base44.entities.BankStatementBalance.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-statement-balances"] });
      qc.invalidateQueries({ queryKey: ["bank-reconciliations"] });
      toast({ title: "Statement balances saved" });
      onSaved?.();
      onClose();
    },
    onError: (err) => toast({ title: "Could not save balances", description: err.message, variant: "destructive" }),
  });

  // Block save only when the opening is an UNCONFIRMED carry-forward.
  const blocked = openingIsCarried && !confirmCarry;

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Statement balances — {month}</DialogTitle>
          <DialogDescription>
            Enter the opening and closing balance from the bank statement. Leave a field blank to
            keep it "not yet entered" — a blank balance is never treated as $0.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs mb-1 block">Period start</Label>
              <Input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="h-8 text-xs" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Period end</Label>
              <Input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="h-8 text-xs" />
            </div>
          </div>

          <div>
            <Label className="text-xs mb-1 block">Opening balance ($)</Label>
            <Input
              type="number" step="0.01" value={opening} placeholder="Not yet entered"
              onChange={(e) => { setOpening(e.target.value); setConfirmCarry(false); }}
              className="h-8 text-xs"
            />
            {openingIsCarried && (
              <div className="mt-2 rounded-md bg-amber-50 border border-amber-200 p-2 text-[11px] text-amber-800">
                <div className="flex items-center gap-1.5 font-medium mb-1">
                  <Copy className="w-3.5 h-3.5" /> Carried forward from {carry.fromMonth}'s closing balance.
                </div>
                Confirm it matches the opening figure printed on this statement — a wrong opening
                balance carries forward silently into every later month.
                <label className="flex items-center gap-2 mt-2 cursor-pointer">
                  <Checkbox checked={confirmCarry} onCheckedChange={(v) => setConfirmCarry(!!v)} />
                  I've confirmed this opening balance against the statement.
                </label>
              </div>
            )}
          </div>

          <div>
            <Label className="text-xs mb-1 block">Closing balance ($)</Label>
            <Input
              type="number" step="0.01" value={closing} placeholder="Not yet entered"
              onChange={(e) => setClosing(e.target.value)} className="h-8 text-xs"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={blocked || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {saveMutation.isPending ? "Saving…" : "Save balances"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Duplicate-candidate report (read-only) ───────────────────────────────────
// Rows identical on (account, date, |amount|, direction, description). Some are
// legitimate (several same-amount MasterCare ACHs on one day), so this REPORTS
// and never deletes. Each group shows its coded/matched state so the operator
// can see the consequence before touching anything.
function DuplicateReport({ transactions }) {
  const [openState, setOpenState] = useState(false);
  const groups = useMemo(() => duplicateGroups(transactions), [transactions]);
  const rowsInvolved = groups.reduce((s, g) => s + g.count, 0);

  return (
    <Card>
      <CardHeader className="pb-2 cursor-pointer" onClick={() => setOpenState((o) => !o)}>
        <CardTitle className="text-sm flex items-center justify-between">
          <span className="flex items-center gap-2">
            {openState ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            Possible duplicate imports
          </span>
          <Badge variant="outline" className={groups.length ? "bg-amber-50 text-amber-800 border-amber-200" : ""}>
            {groups.length === 0 ? "None found" : `${groups.length} group${groups.length === 1 ? "" : "s"} · ${rowsInvolved} rows`}
          </Badge>
        </CardTitle>
      </CardHeader>
      {openState && (
        <CardContent className="pt-0">
          {groups.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No rows share the same account, date, amount, direction and description in this account.
            </p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground mb-3">
                These rows look identical. Some are legitimate (e.g. several same-amount MasterCare
                ACHs on one day), so nothing is removed automatically — this is a report. Check each
                group's coded/matched state before deciding.
              </p>
              <div className="space-y-3">
                {groups.map((g) => (
                  <div key={g.key} className="border rounded-md overflow-hidden">
                    <div className="flex items-center justify-between bg-muted/40 px-3 py-2 text-xs">
                      <span className="font-medium truncate">
                        {g.count}× · {safeFormat(g.transaction_date)} · {money(g.amount)} · {g.direction} · {g.description}
                      </span>
                      <span className="text-muted-foreground shrink-0 ml-2">
                        {g.dispositionedCount} coded/reconciled · {g.matchedCount} payment-matched
                      </span>
                    </div>
                    <Table>
                      <TableBody>
                        {g.rows.map((r) => (
                          <TableRow key={r.id}>
                            <TableCell className="text-xs text-muted-foreground w-40">{r.id.slice(0, 8)}…</TableCell>
                            <TableCell className="text-xs">
                              <Badge variant="outline" className={
                                r.status === "pending_coding"
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : "bg-emerald-50 text-emerald-700 border-emerald-200"
                              }>
                                {r.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs">
                              {r.has_matched_payments ? "payment-matched" : ""}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

// ── Daily drift panel (Plaid-ready) ──────────────────────────────────────────
// A continuous check: does our running balance still equal the bank's reported
// balance as of today? Uses the SAME reconciliation math over the range
// [period start … today]. The "bank reported" figure is a source='plaid' drift
// snapshot (statement_month NULL, period_end = today). Until the Plaid feed is
// live there is no snapshot, so the panel explains what will populate it rather
// than inventing a number.
function DriftPanel({ account, transactions, balances }) {
  const today = todayLA();
  // Latest plaid drift snapshot at/under today.
  const driftSnap = useMemo(() => {
    const snaps = (balances || [])
      .filter((b) => b.source === "plaid" && !b.statement_month && b.closing_balance != null && b.period_end <= today)
      .sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)));
    return snaps[0] || null;
  }, [balances, today]);

  // Opening anchor: the most recent entered opening we can start a running total
  // from — the latest month with an opening_balance and its period_start.
  const anchor = useMemo(() => {
    const withOpening = (balances || [])
      .filter((b) => b.statement_month && b.opening_balance != null && b.period_start)
      .sort((a, b) => String(b.period_start).localeCompare(String(a.period_start)));
    return withOpening[0] || null;
  }, [balances]);

  let body;
  if (!account.plaid_connected) {
    body = (
      <p className="text-xs text-muted-foreground">
        This account isn't Plaid-connected. The daily drift check activates once a Plaid feed writes
        a balance snapshot for it — no code change needed, just the feed.
      </p>
    );
  } else if (!anchor) {
    body = (
      <p className="text-xs text-muted-foreground">
        Enter an opening balance for a month first — the running total starts from there.
      </p>
    );
  } else {
    const rangeTxns = filterByDateRange(transactions, anchor.period_start, today);
    const recon = computeReconciliation({
      transactions: rangeTxns,
      opening: anchor.opening_balance,
      closing: driftSnap ? driftSnap.closing_balance : null,
    });
    body = (
      <div className="space-y-2 text-xs">
        <Row label={`Running balance since ${anchor.period_start}`} value={money(recon.calculatedClosing)} />
        <Row
          label={`Bank reported ${driftSnap ? `(as of ${driftSnap.period_end})` : ""}`}
          value={driftSnap ? money(driftSnap.closing_balance) : NOT_ENTERED}
        />
        {recon.variance !== null && (
          <div className={`flex items-center justify-between font-semibold ${recon.balanced ? "text-emerald-600" : "text-red-600"}`}>
            <span>Drift</span>
            <span>{recon.balanced ? "$0.00 — in sync" : money(recon.variance)}</span>
          </div>
        )}
        {!driftSnap && (
          <p className="text-muted-foreground pt-1">
            No Plaid balance snapshot yet. The feed writes one per day (source='plaid', as-of date);
            this line then shows live drift.
          </p>
        )}
      </div>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Activity className="w-4 h-4" /> Daily drift check
        </CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}

function Row({ label, value, strong, tone }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-mono ${strong ? "font-bold" : ""} ${tone || ""}`}>{value}</span>
    </div>
  );
}

function TransactionReconciliationInner() {
  const { toast } = useToast();
  const { currentLLC, selectedLLCId, scopeLLCIds } = useLLC();
  const [selectedMonth, setSelectedMonth] = useState(null);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [balanceDialogOpen, setBalanceDialogOpen] = useState(false);
  const [manualEntryOpen, setManualEntryOpen] = useState(false);

  const scopedLlcId = scopeLLCIds && scopeLLCIds.length === 1 ? scopeLLCIds[0] : null;

  const { data: functionalRole = null } = useQuery({
    queryKey: ["my-functional-role"],
    queryFn: async () => {
      const me = await base44.auth.me();
      if (!me?.email) return null;
      const a = await base44.entities.FunctionalAssignment.filter({ user_email: me.email });
      return a?.[0]?.assigned_role || null;
    },
  });
  const canAddManually = MANUAL_ENTRY_ROLES.has(functionalRole);

  // Bank accounts for the LLC. Same format-agnostic resolution as elsewhere:
  // BankAccount.llc_id may store the canonical code or (legacy) the entity id.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts-for-llc", currentLLC?.id, scopedLlcId],
    queryFn: async () => {
      const byCode = scopedLlcId ? await base44.entities.BankAccount.filter({ llc_id: scopedLlcId }) : [];
      if (byCode.length > 0) return byCode;
      if (currentLLC?.id && currentLLC.id !== scopedLlcId) {
        const byEntityId = await base44.entities.BankAccount.filter({ llc_id: currentLLC.id });
        if (byEntityId.length > 0) return byEntityId;
      }
      return [];
    },
    enabled: !!scopedLlcId,
  });

  // Default the account to the first once loaded / when the LLC changes.
  useEffect(() => {
    if (bankAccounts.length === 0) { setSelectedAccountId(""); return; }
    if (!bankAccounts.some((b) => b.id === selectedAccountId)) {
      setSelectedAccountId(bankAccounts[0].id);
    }
  }, [bankAccounts, selectedAccountId]);

  const account = bankAccounts.find((b) => b.id === selectedAccountId) || null;

  const { data: transactions = [], isLoading: txLoading } = useQuery({
    queryKey: ["bank-transactions", "reconciliation", selectedAccountId],
    queryFn: () => base44.entities.BankTransaction.filter({ bank_account_id: selectedAccountId }, "", 5000),
    enabled: !!selectedAccountId,
  });

  const { data: balances = [] } = useQuery({
    queryKey: ["bank-statement-balances", selectedAccountId],
    queryFn: () => base44.entities.BankStatementBalance.filter({ bank_account_id: selectedAccountId }, "", 500),
    enabled: !!selectedAccountId,
  });

  const rollups = useMemo(() => monthlyRollups(transactions, balances), [transactions, balances]);

  // Default month = most recent with data.
  useEffect(() => {
    if (rollups.length === 0) { setSelectedMonth(null); return; }
    if (!rollups.some((r) => r.month === selectedMonth)) setSelectedMonth(rollups[0].month);
  }, [rollups, selectedMonth]);

  const monthData = rollups.find((r) => r.month === selectedMonth) || null;
  const carry = useMemo(
    () => (selectedMonth ? carryForwardOpening(selectedMonth, balances) : null),
    [selectedMonth, balances]
  );
  const guidance = monthData ? fixVarianceGuidance(monthData.variance) : [];

  // Fail-loud on all / facility scope until proper facility-level filtering exists.
  if (selectedLLCId === "all" || !selectedLLCId || (typeof selectedLLCId === "string" && selectedLLCId.startsWith("fac:"))) {
    return (
      <div>
        <PageHeader title="Bank Reconciliation" description="Prove each month ties out — by balance, not by ticking rows" />
        <div className="mb-6"><ScopeSelector /></div>
        <Card><CardContent className="p-8 text-center text-muted-foreground text-sm">
          Please select a specific LLC to reconcile.
        </CardContent></Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Bank Reconciliation"
        description={`Prove each month ties out — ${currentLLC?.name || "selected LLC"}`}
      />
      <div className="mb-6"><ScopeSelector /></div>

      {/* Controls */}
      <div className="flex flex-wrap gap-3 mb-6 items-center">
        <Select value={selectedAccountId} onValueChange={setSelectedAccountId}>
          <SelectTrigger className="w-64 h-8 text-xs"><SelectValue placeholder="Bank account" /></SelectTrigger>
          <SelectContent>
            {bankAccounts.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.account_name} ····{b.last_four || "????"}{b.plaid_connected ? " · Plaid" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={selectedMonth || ""} onValueChange={setSelectedMonth} disabled={rollups.length === 0}>
          <SelectTrigger className="w-52 h-8 text-xs"><SelectValue placeholder="Statement month" /></SelectTrigger>
          <SelectContent>
            {rollups.map((r) => (
              <SelectItem key={r.month} value={r.month}>
                {r.month} {r.monthClosed ? "✓" : r.balanced ? "· ties out" : r.variance !== null ? "· variance" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {canAddManually && account && (
          <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5" onClick={() => setManualEntryOpen(true)}>
            <Plus className="w-3.5 h-3.5" /> Add transaction
          </Button>
        )}
      </div>

      {txLoading ? (
        <div className="flex justify-center py-12">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : !account ? (
        <EmptyState icon={Calendar} title="No bank account" description="This LLC has no bank account to reconcile." />
      ) : !monthData ? (
        <EmptyState icon={Calendar} title="No transactions" description="No imported transactions for this account yet." />
      ) : (
        <div className="space-y-6">
          {/* The proof */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center justify-between">
                <span>The proof — {monthData.month}</span>
                <Button size="sm" variant="outline" className="h-7 text-xs gap-1.5" onClick={() => setBalanceDialogOpen(true)}>
                  <Pencil className="w-3.5 h-3.5" /> {monthData.balance ? "Edit balances" : "Enter balances"}
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="max-w-md space-y-2 text-sm">
                <Row label="Opening balance" value={monthData.openingEntered ? money(monthData.opening) : NOT_ENTERED} />
                <Row label="+ Deposits in period" value={money(monthData.deposits)} tone="text-emerald-600" />
                <Row label="− Withdrawals in period" value={money(monthData.withdrawals)} tone="text-red-600" />
                <div className="border-t pt-2">
                  <Row label="= Calculated closing" value={monthData.calculatedClosing !== null ? money(monthData.calculatedClosing) : NOT_ENTERED} strong />
                </div>
                <Row label="vs Statement closing" value={monthData.closingEntered ? money(monthData.closing) : NOT_ENTERED} />
              </div>
            </CardContent>
          </Card>

          {/* Two separate figures — never conflated */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Balance variance */}
            <Card className={
              monthData.variance === null ? "" : monthData.balanced ? "border-emerald-300" : "border-red-300"
            }>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-1">Balance variance</p>
                {monthData.variance === null ? (
                  <>
                    <p className="text-lg font-bold text-muted-foreground">—</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Enter the opening and statement closing balance to check the money.
                    </p>
                  </>
                ) : monthData.balanced ? (
                  <>
                    <p className="text-lg font-bold text-emerald-600 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" /> $0.00 — ties out
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">The money is reconciled for this month.</p>
                  </>
                ) : (
                  <>
                    <p className="text-2xl font-bold text-red-600">{money(monthData.variance)}</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Statement closing minus calculated closing. Not reconciled until this is $0.00.
                    </p>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Dispositioned count */}
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-1">Dispositioned rows</p>
                <p className={`text-lg font-bold ${monthData.allDispositioned ? "text-emerald-600" : "text-amber-600"}`}>
                  {monthData.dispositionedCount} of {monthData.txCount}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {monthData.allDispositioned
                    ? "Every row is coded or reconciled."
                    : `${monthData.undispositionedCount} row${monthData.undispositionedCount === 1 ? "" : "s"} still need coding (at /expense-coding).`}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Closed banner — needs BOTH clean */}
          <div className={`flex items-center gap-2 p-3 rounded-md text-sm font-medium ${
            monthData.monthClosed ? "bg-emerald-50 text-emerald-700" : "bg-muted/40 text-muted-foreground"
          }`}>
            {monthData.monthClosed ? (
              <><CheckCircle2 className="w-4 h-4" /> Month closed — ties out and every row is explained.</>
            ) : (
              <><Info className="w-4 h-4" /> Not closed yet — a month closes only when the money ties out AND every row is dispositioned.</>
            )}
          </div>

          {/* Gap detection */}
          {monthData.gap?.hasGap && (
            <div className="flex items-start gap-2 p-3 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{monthData.gap.message}</span>
            </div>
          )}

          {/* Fix-the-variance guidance */}
          {guidance.length > 0 && (
            <Card className="border-red-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2 text-red-700">
                  <AlertTriangle className="w-4 h-4" /> How to close the {money(Math.abs(monthData.variance))} gap
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {guidance.map((g) => (
                  <div key={g.type} className="text-xs">
                    <p className="font-medium">{g.title}</p>
                    <p className="text-muted-foreground mt-0.5">{g.text}</p>
                    {g.canAddTransaction && canAddManually && (
                      <Button size="sm" variant="outline" className="h-7 text-xs gap-1.5 mt-2" onClick={() => setManualEntryOpen(true)}>
                        <Plus className="w-3.5 h-3.5" /> Add the missing transaction
                      </Button>
                    )}
                  </div>
                ))}
                <p className="text-[11px] text-muted-foreground flex items-center gap-1 pt-1 border-t">
                  <ArrowRight className="w-3 h-3" /> The duplicate-candidate report below lists any double-imported rows for this account.
                </p>
              </CardContent>
            </Card>
          )}

          <DriftPanel account={account} transactions={transactions} balances={balances} />

          <DuplicateReport transactions={transactions} />
        </div>
      )}

      <BalanceEntryDialog
        open={balanceDialogOpen}
        onClose={() => setBalanceDialogOpen(false)}
        bankAccountId={selectedAccountId}
        llcId={scopedLlcId}
        month={selectedMonth}
        existing={monthData?.balance || null}
        carry={carry}
        onSaved={() => toast({ title: "Reconciliation updated" })}
      />

      {canAddManually && account && (
        <ManualBankTransactionDialog
          open={manualEntryOpen}
          onOpenChange={setManualEntryOpen}
          bankAccountIdLock={selectedAccountId}
          llcIdFilter={scopedLlcId}
        />
      )}
    </div>
  );
}

export default function TransactionReconciliation() {
  return (
    <FinanceWrapper>
      <TransactionReconciliationInner />
    </FinanceWrapper>
  );
}
