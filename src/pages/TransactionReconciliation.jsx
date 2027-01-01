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

import { filterAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import {
  CheckCircle2, AlertTriangle, Calendar, Plus, Pencil, Copy,
  ArrowRight, Info, Activity, ChevronDown, ChevronRight, Layers, FileStack,
  FileText, Upload, Eye, Trash2, XCircle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableRow, TableHead, TableHeader } from "@/components/ui/table";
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
import { fetchLinkedDepositIds } from "@/lib/depositMatchLinks";
import {
  monthlyRollups,
  monthBounds,
  carryForwardOpening,
  fixVarianceGuidance,
  duplicateGroups,
  computeReconciliation,
  filterByDateRange,
} from "@/lib/bankReconciliation";
import {
  listBankStatementDocuments,
  groupStatementsByMonth,
  getStatementSignedUrl,
  uploadBankStatementDocument,
  softDeleteStatement,
  formatFileSize,
  STATEMENT_DELETE_ROLES,
} from "@/lib/bankStatementDocumentsData";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// Earliest month the "statement on file" indicator applies to — per spec,
// Jan 2026 onward. Months before this never show the dot either way.
const STATEMENT_TRACKING_START_MONTH = "2026-01";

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
// and never deletes. Each row shows what an operator actually needs to judge a
// group — check #, payee, category (code + name), facility, allocation note and
// the import batch it arrived on — plus its coded/matched state. The internal
// row id is technical noise, so it lives on hover and behind a per-group
// "Technical IDs" expander, never as a column.
//
// The import batch is the whole story on a group like the 5× / 3× $8,000
// "INVESTMENT" entries: same batch across a group means the same file was loaded
// twice (a double-loaded import); different batches mean the same item was
// entered on separate occasions (repeated manual entry / re-import). Those are
// different problems, so the group header labels which shape it is and the batch
// column colours each distinct batch so an all-different group is obvious.

// Colour for an import-batch chip, keyed off the batch's index WITHIN its group
// (the rows are labelled "Batch 1", "Batch 2"… in first-seen order per group).
// The point is contrast inside one group — so an all-different group lights up as
// many colours and a double-loaded group stays a single colour. A hand-entered
// row (no batch) reads "Manual entry" instead.
function batchTagClasses(idx) {
  // Distinct, colour-blind-friendly hues so different batches in one group are
  // instantly distinguishable. Cycles if a group somehow spans more than these.
  const palette = [
    "bg-sky-50 text-sky-700 border-sky-200",
    "bg-violet-50 text-violet-700 border-violet-200",
    "bg-amber-50 text-amber-800 border-amber-200",
    "bg-rose-50 text-rose-700 border-rose-200",
    "bg-teal-50 text-teal-700 border-teal-200",
    "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200",
  ];
  return palette[idx % palette.length];
}

function DuplicateReport({ transactions }) {
  const [openState, setOpenState] = useState(false);
  const [idsOpen, setIdsOpen] = useState({}); // per-group "Technical IDs" toggle
  // Matched state comes from the link rows, not the cached flag.
  const { data: linkedIds = null } = useQuery({
    queryKey: ["bank-transactions", "deposit-match-links"],
    queryFn: fetchLinkedDepositIds,
  });
  const groups = useMemo(() => duplicateGroups(transactions, linkedIds), [transactions, linkedIds]);
  const rowsInvolved = groups.reduce((s, g) => s + g.count, 0);

  // The transaction ids caught in duplicate groups — a small subset. We join
  // their coded facility / category / note from TransactionAllocation (a coded
  // transaction carries none of these on the bank_transaction row itself; they
  // live on its allocation split(s), and a transaction can be split).
  const dupTxIds = useMemo(
    () => groups.flatMap((g) => g.rows.map((r) => r.id)),
    [groups]
  );

  const { data: allocations = [] } = useQuery({
    queryKey: ["dup-allocations", dupTxIds],
    queryFn: () =>
      filterAll("TransactionAllocation", { bank_transaction_id: { $in: dupTxIds } }, ""),
    enabled: openState && dupTxIds.length > 0,
  });
  const { data: categories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => filterAll("ExpenseCategory", { active: true }, "code"),
    enabled: openState,
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: openState,
  });

  const catById = useMemo(() => {
    const m = new Map();
    categories.forEach((c) => m.set(c.id, c));
    return m;
  }, [categories]);
  const facById = useMemo(() => {
    const m = new Map();
    facilities.forEach((f) => m.set(f.id, f));
    return m;
  }, [facilities]);
  const allocsByTx = useMemo(() => {
    const m = new Map();
    allocations.forEach((a) => {
      if (!a.bank_transaction_id) return;
      if (!m.has(a.bank_transaction_id)) m.set(a.bank_transaction_id, []);
      m.get(a.bank_transaction_id).push(a);
    });
    return m;
  }, [allocations]);

  // UI facility label keeps the "#NN " prefix (CLAUDE.md §15 — prefix is a
  // UI-only label; PDFs strip it, screens keep it).
  const facilityLabel = (f) =>
    f ? `${f.home_number ? `#${f.home_number} ` : ""}${f.name}` : null;

  // Coded facility/category/note for one row, from its allocation split(s).
  // Falls back to the bank_transaction's own facility_id for a row that isn't
  // coded yet (allocations only exist once coded).
  const codingForRow = (r) => {
    const allocs = allocsByTx.get(r.id) || [];
    const catLabels = [];
    const facNames = new Set();
    const notes = [];
    for (const a of allocs) {
      const cat = catById.get(a.expense_category_id);
      if (cat) catLabels.push(`${cat.code ? `${cat.code} ` : ""}${cat.name || ""}`.trim());
      const f = facById.get(a.facility_id);
      if (f) facNames.add(facilityLabel(f));
      if (a.notes) notes.push(a.notes);
    }
    if (facNames.size === 0 && r.facility_id) {
      const f = facById.get(r.facility_id);
      if (f) facNames.add(facilityLabel(f));
    }
    const uniq = (arr) => [...new Set(arr.filter(Boolean))];
    return {
      category: uniq(catLabels).join(", ") || null,
      facility:
        facNames.size > 1 ? "Multiple" : [...facNames][0] || null,
      note: uniq(notes).join(" · ") || null,
    };
  };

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
                ACHs on one day), so nothing is removed automatically — this is a report. Compare the
                columns below, and note the import batch: a group that shares <em>one</em> batch is
                usually a double-loaded file, while a group spanning <em>different</em> batches is
                usually the same item entered more than once.
              </p>
              <div className="space-y-4">
                {groups.map((g) => (
                  <div key={g.key} className="border rounded-md overflow-hidden">
                    {/* Shared identity of the group (date/amount are identical for
                        every row by definition), plus the batch story + counts. */}
                    <div className="bg-muted/40 px-3 py-2 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium truncate">
                          {g.count}× · {safeFormat(g.transaction_date)} · {money(g.amount)} · {g.direction} · {g.description}
                        </span>
                        <span className="text-muted-foreground shrink-0">
                          {g.dispositionedCount} coded/reconciled · {g.matchedCount} payment-matched
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {g.multiBatch ? (
                          <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 gap-1">
                            <Layers className="w-3 h-3" />
                            {g.distinctSourceCount} different import batches — likely repeated manual entry
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="bg-sky-50 text-sky-700 border-sky-200 gap-1">
                            <FileStack className="w-3 h-3" />
                            {g.hasManualEntry ? "All hand-entered" : "Same import batch — likely a double-loaded file"}
                          </Badge>
                        )}
                        <button
                          type="button"
                          className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                          onClick={() => setIdsOpen((s) => ({ ...s, [g.key]: !s[g.key] }))}
                        >
                          {idsOpen[g.key] ? "Hide technical IDs" : "Technical IDs"}
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-[11px] h-8">Check #</TableHead>
                            <TableHead className="text-[11px] h-8">Payee</TableHead>
                            <TableHead className="text-[11px] h-8">Category</TableHead>
                            <TableHead className="text-[11px] h-8">Facility</TableHead>
                            <TableHead className="text-[11px] h-8">Note</TableHead>
                            <TableHead className="text-[11px] h-8">Import batch</TableHead>
                            <TableHead className="text-[11px] h-8">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {g.rows.map((r) => {
                            const coding = codingForRow(r);
                            // Batch index within THIS group → colour + "Batch N".
                            const batchIdx = r.import_batch_id
                              ? g.batchIds.indexOf(r.import_batch_id)
                              : -1;
                            return (
                              <React.Fragment key={r.id}>
                                <TableRow
                                  title={`Row ID ${r.id}${r.external_id ? ` · External ID ${r.external_id}` : ""}${r.import_batch_id ? ` · Import batch ${r.import_batch_id}` : ""}`}
                                >
                                  <TableCell className="text-xs font-mono">{r.check_number || <span className="text-muted-foreground">—</span>}</TableCell>
                                  <TableCell className="text-xs">{r.vendor_name || <span className="text-muted-foreground italic">Not set</span>}</TableCell>
                                  <TableCell className="text-xs">{coding.category || <span className="text-muted-foreground">—</span>}</TableCell>
                                  <TableCell className="text-xs">{coding.facility || <span className="text-muted-foreground">—</span>}</TableCell>
                                  <TableCell className="text-xs max-w-[16rem] truncate" title={coding.note || undefined}>
                                    {coding.note || <span className="text-muted-foreground">—</span>}
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    {r.import_batch_id ? (
                                      <Badge
                                        variant="outline"
                                        className={batchTagClasses(batchIdx)}
                                        title={r.import_batch_id}
                                      >
                                        Batch {batchIdx + 1}
                                      </Badge>
                                    ) : (
                                      <Badge variant="outline" className="text-muted-foreground">
                                        Manual entry
                                      </Badge>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-xs">
                                    <span className="flex items-center gap-1.5 flex-wrap">
                                      <Badge variant="outline" className={
                                        r.status === "pending_coding"
                                          ? "bg-amber-50 text-amber-800 border-amber-200"
                                          : "bg-emerald-50 text-emerald-700 border-emerald-200"
                                      }>
                                        {r.status}
                                      </Badge>
                                      {r.is_matched && (
                                        <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
                                          payment-matched
                                        </Badge>
                                      )}
                                    </span>
                                  </TableCell>
                                </TableRow>
                                {idsOpen[g.key] && (
                                  <TableRow className="bg-muted/20">
                                    <TableCell colSpan={7} className="text-[11px] font-mono text-muted-foreground py-1.5">
                                      Row ID {r.id}
                                      {r.import_batch_id ? ` · Import batch ${r.import_batch_id}` : ""}
                                      {r.external_id ? ` · External ID ${r.external_id}` : ""}
                                    </TableCell>
                                  </TableRow>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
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

// ── Bank statement card ──────────────────────────────────────────────────────
// One PDF per (bank_account, statement_month), permanently retained. Never
// hard-deleted — a "delete" is a soft-delete restricted to the Leadership
// tier (app_manager, executive_director, office_manager) and the row stays
// as a prior version forever.
function BankStatementCard({ bankAccountId, llcId, month, statementsForMonth, canDelete, currentUserId }) {
  const who = usePersonLabel();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [priorOpen, setPriorOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // row being soft-deleted
  const [deleteReason, setDeleteReason] = useState("");
  const fileInputRef = React.useRef(null);

  const rows = statementsForMonth || [];
  const current = rows[0] || null;
  const priorVersions = rows.slice(1);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["bank-statement-documents", bankAccountId] });
  };

  const uploadMutation = useMutation({
    mutationFn: (file) => uploadBankStatementDocument({ bankAccountId, llcId, monthKey: month, file }),
    onSuccess: () => {
      invalidate();
      toast({ title: "Statement uploaded" });
    },
    onError: (err) => toast({ title: "Could not upload statement", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => softDeleteStatement(deleteTarget.id, { deletedBy: currentUserId, reason: deleteReason || null }),
    onSuccess: () => {
      invalidate();
      toast({ title: "Statement removed" });
      setDeleteTarget(null);
      setDeleteReason("");
    },
    onError: (err) => toast({ title: "Could not remove statement", description: err.message, variant: "destructive" }),
  });

  const [viewing, setViewing] = useState(false);
  const viewStatement = async (doc) => {
    setViewing(true);
    try {
      const url = await getStatementSignedUrl(doc);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      toast({ title: "Could not open statement", description: err.message, variant: "destructive" });
    } finally {
      setViewing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center justify-between">
          <span className="flex items-center gap-2"><FileText className="w-4 h-4" /> Bank statement</span>
          {!current && (
            <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200 gap-1">
              <AlertTriangle className="w-3 h-3" /> No statement on file
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) uploadMutation.mutate(file);
          }}
        />
        <div className="flex items-center gap-2">
          <Button
            size="sm" variant="outline" className="h-8 text-xs gap-1.5"
            disabled={uploadMutation.isPending || !bankAccountId || !month}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="w-3.5 h-3.5" /> {uploadMutation.isPending ? "Uploading…" : current ? "Upload new version" : "Upload PDF"}
          </Button>
          {current && (
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5" disabled={viewing} onClick={() => viewStatement(current)}>
              <Eye className="w-3.5 h-3.5" /> View
            </Button>
          )}
        </div>

        {current ? (
          <div className="text-xs space-y-1">
            <div className="font-medium truncate" title={current.file_name}>{current.file_name}</div>
            <div className="text-muted-foreground">
              {current.file_size ? `${formatFileSize(current.file_size)} · ` : ""}
              Uploaded by {who(current.uploaded_by) || "—"} on {safeFormat(current.uploaded_at)}
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No bank statement PDF has been uploaded for this account and month yet.
          </p>
        )}

        {priorVersions.length > 0 && (
          <div className="pt-1 border-t">
            <button
              type="button"
              className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground flex items-center gap-1"
              onClick={() => setPriorOpen((o) => !o)}
            >
              {priorOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              {priorVersions.length} prior version{priorVersions.length === 1 ? "" : "s"}
            </button>
            {priorOpen && (
              <ul className="mt-2 space-y-2">
                {priorVersions.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-2 text-[11px] bg-muted/30 rounded px-2 py-1.5">
                    <span className="truncate">
                      <span className="font-medium">{v.file_name}</span>
                      <span className="text-muted-foreground"> — {who(v.uploaded_by) || "—"}, {safeFormat(v.uploaded_at)}</span>
                    </span>
                    <span className="flex items-center gap-1 shrink-0">
                      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => viewStatement(v)}>
                        View
                      </Button>
                      {canDelete && (
                        <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px] text-red-600" onClick={() => setDeleteTarget(v)}>
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {current && canDelete && (
          <div className="pt-1">
            <Button size="sm" variant="ghost" className="h-7 text-[11px] text-red-600 gap-1" onClick={() => setDeleteTarget(current)}>
              <Trash2 className="w-3.5 h-3.5" /> Remove current statement
            </Button>
          </div>
        )}
      </CardContent>

      <Dialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) { setDeleteTarget(null); setDeleteReason(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove statement</DialogTitle>
            <DialogDescription>
              This is a soft delete — the file "{deleteTarget?.file_name}" is kept on record and never actually
              removed; it will just stop showing as on file. Leadership tier only.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label className="text-xs mb-1 block">Reason (optional)</Label>
            <Input value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} className="h-8 text-xs" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="destructive" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate()}>
              {deleteMutation.isPending ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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

// One of the three closing checks (ties out / dispositioned / statement on
// file). `ok` may be undefined (no month selected yet) — renders as unknown.
function ClosingCheckBadge({ ok, okLabel, notOkLabel }) {
  const Icon = ok ? CheckCircle2 : ok === false ? XCircle : Info;
  const classes = ok
    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
    : ok === false
      ? "bg-amber-50 text-amber-800 border-amber-200"
      : "bg-muted/40 text-muted-foreground border-transparent";
  return (
    <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium ${classes}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{ok ? okLabel : ok === false ? notOkLabel : "—"}</span>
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
  const canDeleteStatement = STATEMENT_DELETE_ROLES.has(functionalRole);

  const { data: currentUser = null } = useQuery({
    queryKey: ["me-for-bank-statements"],
    queryFn: () => base44.auth.me().catch(() => null),
  });
  const currentUserIdentity = currentUser?.email || currentUser?.id || null;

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
    queryFn: () => filterAll("BankTransaction", { bank_account_id: selectedAccountId }, ""),
    enabled: !!selectedAccountId,
  });

  const { data: balances = [] } = useQuery({
    queryKey: ["bank-statement-balances", selectedAccountId],
    queryFn: () => base44.entities.BankStatementBalance.filter({ bank_account_id: selectedAccountId }, "", 500),
    enabled: !!selectedAccountId,
  });

  const { data: statementDocs = [] } = useQuery({
    queryKey: ["bank-statement-documents", selectedAccountId],
    queryFn: () => listBankStatementDocuments(selectedAccountId),
    enabled: !!selectedAccountId,
  });
  const statementsByMonth = useMemo(() => groupStatementsByMonth(statementDocs), [statementDocs]);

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

  const statementsForSelectedMonth = (selectedMonth && statementsByMonth.get(selectedMonth)) || [];
  const hasStatementForSelectedMonth = statementsForSelectedMonth.length > 0;

  // A month is "Closed" only when ALL THREE hold: it ties out, every row is
  // dispositioned (both already in monthData.monthClosed — the existing
  // balance + coding check), AND a bank statement PDF is on file. Each is
  // shown as its own badge below rather than collapsing straight to one
  // computed label.
  const closedChecks = monthData
    ? {
        tiesOut: !!monthData.balanced,
        allDispositioned: !!monthData.allDispositioned,
        statementOnFile: hasStatementForSelectedMonth,
      }
    : null;
  const monthFullyClosed = !!(closedChecks && closedChecks.tiesOut && closedChecks.allDispositioned && closedChecks.statementOnFile);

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
            {rollups.map((r) => {
              // "Statement on file" dot applies from Jan 2026 onward only.
              const showStatementDot = r.month >= STATEMENT_TRACKING_START_MONTH;
              const hasStatement = (statementsByMonth.get(r.month) || []).length > 0;
              return (
                <SelectItem key={r.month} value={r.month}>
                  <span className="inline-flex items-center gap-1.5">
                    {r.month} {r.monthClosed ? "✓" : r.balanced ? "· ties out" : r.variance !== null ? "· variance" : ""}
                    {showStatementDot && (
                      <span
                        title={hasStatement ? "Statement on file" : "No statement on file"}
                        className={`inline-block w-1.5 h-1.5 rounded-full ${hasStatement ? "bg-emerald-500" : "bg-amber-500"}`}
                      />
                    )}
                  </span>
                </SelectItem>
              );
            })}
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
          {/* The proof + the statement it ties out against, side by side */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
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

            <BankStatementCard
              bankAccountId={selectedAccountId}
              llcId={account?.llc_id || scopedLlcId}
              month={selectedMonth}
              statementsForMonth={statementsForSelectedMonth}
              canDelete={canDeleteStatement}
              currentUserId={currentUserIdentity}
            />
          </div>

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

          {/* Three checks, shown individually — a month can only show as
              "Closed" when ALL THREE are true. Never collapsed to a single
              computed label with no visible breakdown. */}
          <Card>
            <CardContent className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <ClosingCheckBadge
                  ok={closedChecks?.tiesOut}
                  okLabel="Ties out"
                  notOkLabel="Doesn't tie out"
                />
                <ClosingCheckBadge
                  ok={closedChecks?.allDispositioned}
                  okLabel="Every row dispositioned"
                  notOkLabel="Rows still need coding"
                />
                <ClosingCheckBadge
                  ok={closedChecks?.statementOnFile}
                  okLabel="Statement on file"
                  notOkLabel="No statement on file"
                />
              </div>
              <div className={`flex items-center gap-2 p-2.5 rounded-md text-sm font-medium ${
                monthFullyClosed ? "bg-emerald-50 text-emerald-700" : "bg-muted/40 text-muted-foreground"
              }`}>
                {monthFullyClosed ? (
                  <><CheckCircle2 className="w-4 h-4" /> Month closed — ties out, every row is explained, and the statement is on file.</>
                ) : (
                  <><Info className="w-4 h-4" /> Not closed yet — a month closes only when all three checks above are clean.</>
                )}
              </div>
            </CardContent>
          </Card>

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
