import { listAll, filterAll, paginate } from "@/lib/paginatedFetch";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format, parseISO, differenceInCalendarDays } from "date-fns";
import { Search, ArrowDownToLine, Building2, Loader2, Plus, X, Tag, Link2, Unlink, CheckCircle2, Layers, ChevronRight, ChevronDown, Wallet, AlertTriangle, Sparkles, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import PostPaymentSplitDialog from "@/components/billing/PostPaymentSplitDialog";
import PayerLumpBatchDialog from "@/components/billing/PayerLumpBatchDialog";
import CandidateInvoiceDialog from "@/components/billing/CandidateInvoiceDialog";
import ReadyToReconcilePanel from "@/components/billing/ReadyToReconcilePanel";
import MasterCareDepositsPanel from "@/components/billing/MasterCareDepositsPanel";
import { planReadyToReconcile, countReadyDeposits } from "@/lib/readyToReconcile";
import { isDepositTransaction, accountTypeOf } from "@/lib/financeUtils";
import { facilityOptionsForTransaction } from "@/lib/codingSort";
import { groupCodingCategories } from "@/lib/workerAdvances";
import { llcShortName } from "@/lib/llcLabel";
import { fetchLinkedDepositIds, isDepositMatched } from "@/lib/depositMatchLinks";
import {
  NEXT_STEP,
  NEXT_STEP_LABELS,
  NEXT_STEP_ORDER,
  buildReconcileIndex,
  buildInvoiceBalanceIndex,
  computeNextStep,
  emptyNextStepCounts,
} from "@/lib/depositNextStep";
import {
  buildReconcileCards,
  sumSelectedCards,
  sumSelectedByKind,
  collectSelectedIds,
  isExactSum,
  isLivePniDeposit,
  pniMatchesLlcScope,
  scoreReconcileRow,
  rankReconcileCards,
  bestReconcileCard,
  bestReconcileCardByScore,
  isNearDepositDate,
  isAtMostDeposit,
  NEAR_DATE_DAYS,
  UNAMBIGUOUS_NEAR_DAYS,
  UNAMBIGUOUS_CLEAR_DAYS,
} from "@/lib/reconcileGrouping";
import { residentFullName } from "@/lib/residentName";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// The deposit's best human-readable reference, mirroring the prefill order the
// PostPaymentSplitDialog uses for reference_number (#252).
//
// This used to fall through `t.external_id`, which is not a column on
// bank_transaction — it read undefined on every row, so the middle term never
// contributed anything. check_number → description are the real columns.
function depositReference(t) {
  return t.check_number || t.description || "—";
}

// Hard safety stop on the paging loop: 20 pages = 20,000 deposits, far past any
// real queue. Hitting it flags the load truncated instead of spinning forever.
const MAX_DEPOSIT_PAGES = 20;

// Stable identity for the query's default value, so `useQuery`'s fallback isn't a
// fresh object on every render (which would re-run every downstream useMemo).
const EMPTY_QUEUE = { transactions: [], loaded: 0, total: 0, cappedOut: false };
const EMPTY_LINKS = new Set();

// Read EVERY row matching `query`, in 1000-row pages, via the ONE shared
// pagination helper (src/lib/paginatedFetch.js) — never a local offset-loop.
// `cappedOut` is true only if MAX_DEPOSIT_PAGES was hit with a full last page;
// the amber banner below keys off it (plus the count() comparison) so a
// server-side row cap ever tuned below 1000 is surfaced, not hidden.
function fetchAllPages(entity, query, sort) {
  return paginate(entity, "filter", [query, sort], { maxPages: MAX_DEPOSIT_PAGES });
}

function fetchAllDeposits(query) {
  return fetchAllPages(base44.entities.BankTransaction, query, "-transaction_date");
}

// The candidate pool behind "Ready to reconcile": EVERY unlinked payment and
// live PNI deposit row, across all LLCs, read to completion. The filters are
// the SAME server-side guards ReconcileDepositDialog applies to its own two
// queries (see the comments there) minus the per-deposit LLC scope, which
// planReadyToReconcile re-applies per deposit so each one is judged against
// exactly the pool its dialog would show. ~2,800 rows live: three pages.
async function fetchReconcilePool() {
  const [payments, pni] = await Promise.all([
    fetchAllPages(
      base44.entities.AccountingPayment,
      { bank_transaction_id: null, cash_not_deposited: false },
      "-payment_date",
    ),
    fetchAllPages(
      base44.entities.PniTransaction,
      {
        bank_transaction_id: null,
        written_off_at: null,
        voided_at: null,
        deleted_at: null,
        txn_type: "deposit",
        cash_not_deposited: false,
      },
      "-transaction_date",
    ),
  ]);
  return {
    payments: payments.rows,
    pniTransactions: pni.rows,
    cappedOut: payments.cappedOut || pni.cappedOut,
  };
}

const EMPTY_POOL = { payments: [], pniTransactions: [], cappedOut: false };

// Open/overdue invoices, read to completion, for the "Match to invoice"
// next-step hint: a deposit whose amount equals an open invoice balance in its
// LLC. This is a SINGLE bulk read (one paged query, ~450 rows live), NOT a
// per-row query — the same shape as the reconcile pool above. The status filter
// mirrors CandidateInvoiceDialog's own candidate pool.
async function fetchOpenInvoices() {
  const { rows } = await fetchAllPages(
    base44.entities.AccountingInvoice,
    { status: { $in: ["open", "overdue"] } },
    "-date",
  );
  return rows;
}

// Quiet next-step badge styles — low-saturation tints so the column reads as a
// hint, never a call to action. See DO-NOT: this is display + filtering only.
const NEXT_STEP_BADGE = {
  [NEXT_STEP.RECONCILE]: "bg-emerald-50 text-emerald-700 border border-emerald-100",
  [NEXT_STEP.MATCH]: "bg-blue-50 text-blue-700 border border-blue-100",
  [NEXT_STEP.CODE]: "bg-violet-50 text-violet-700 border border-violet-100",
  [NEXT_STEP.RESEARCH]: "bg-slate-50 text-slate-500 border border-slate-100",
};

// Sortable columns and their persisted defaults. Default is newest-first, which
// is the order the queue query already returns (-transaction_date).
const SORT_KEYS = new Set(["date", "amount", "description", "status", "llc"]);
const DEFAULT_SORT = { sortKey: "date", sortDir: "desc" };

// Status ordering for the "Status" column sort: unresolved first, then coded,
// then matched/reconciled.
const STATUS_RANK = { open: 0, coded: 1, ar_matched: 2 };
const STATUS_LABEL = { open: "Open", coded: "Coded", ar_matched: "Matched" };
const STATUS_BADGE = {
  open: "bg-amber-100 text-amber-700",
  coded: "bg-blue-100 text-blue-700",
  ar_matched: "bg-emerald-100 text-emerald-700",
};

// Filter selections survive a reload: the operator works one LLC at a time,
// often across sessions. Only the LLC pick and the open-only toggle persist —
// the search box is deliberately transient.
const FILTER_STORAGE_KEY = "depositMatchingFilters";

function loadStoredFilters() {
  try {
    const raw = window.localStorage.getItem(FILTER_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// Resolved-state of a deposit, used to drive the mutually-exclusive actions.
// AR-matched (payments posted) and income/refund-coded (allocations posted) are
// DB-guarded to be mutually exclusive; this mirrors that block in the UI.
// "Matched" is read from the link rows (linkedIds — see depositMatchLinks.js),
// NOT from the cached has_matched_payments flag, which had drifted.
function depositState(t, codedTxIds, linkedIds) {
  if (isDepositMatched(t, linkedIds)) return "ar_matched";
  if (t.status === "coded" || codedTxIds.has(t.id)) return "coded";
  return "open";
}

// ── Code Deposit dialog ──────────────────────────────────────────────────────
// Code an incoming deposit to income (real other-income: placement/consulting)
// OR to an expense category (a REFUND, which nets that expense down in the
// reports). Mirrors the expense-coding write path: wipe prior allocations →
// create new → validateAndCodeTransaction. On RPC rejection the just-created
// allocations are deleted so a rejected coding leaves NO phantom rows polluting
// the Profitability nets.
function CodeDepositDialog({ deposit, facilities, categories, onClose, onSuccess }) {
  const { toast } = useToast();
  const depositAmount = useMemo(() => Math.abs(Number(deposit?.amount) || 0), [deposit]);

  // Scope the Facility picker to the deposit's LLC and auto-select when the LLC
  // has exactly one facility — the SAME helper (and single-facility auto-select
  // rule) ExpenseCoding uses via facilityOptionsForTransaction(). Coding this
  // company's deposit to another company's facility is exactly what the scope
  // prevents. When the deposit has no llc_id (or none match), the helper falls
  // back to the full list without auto-selecting, and unscopedFacilities drives
  // the hint that says so.
  const { options: facilityOptions, autoFacilityId } = useMemo(
    () => facilityOptionsForTransaction(facilities, deposit),
    [facilities, deposit]
  );
  const unscopedFacilities = !autoFacilityId && facilityOptions === facilities;

  const [lines, setLines] = useState([
    { facility_id: autoFacilityId || deposit?.facility_id || "", category_id: "", amount: depositAmount.toFixed(2), notes: "" },
  ]);

  const setLine = (i, patch) => setLines(prev => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const addLine = () => setLines(prev => [...prev, { facility_id: autoFacilityId || "", category_id: "", amount: "", notes: "" }]);
  const removeLine = (i) => setLines(prev => prev.filter((_, idx) => idx !== i));

  // Split the codeable categories into the income/expense list (shown flat, with
  // per-item badges) and the non-expense holding buckets (999 Uncategorized,
  // etc.), which get their own "Non-expense" heading — the same grouped
  // treatment the Check Register coding dropdown uses (groupCodingCategories).
  // 999 is the P&L-neutral home for a deposit whose purpose can't be determined
  // (e.g. an ACCTVERIFY micro-deposit); without this group it was unreachable.
  const { expense: incomeExpenseCats, nonExpense: nonExpenseCats } = useMemo(
    () => groupCodingCategories(categories),
    [categories]
  );

  const totalAllocated = useMemo(
    () => lines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0),
    [lines]
  );
  const remaining = depositAmount - totalAllocated;
  const balanced = Math.abs(remaining) < 0.005;
  const allLinesComplete = lines.every(l => l.facility_id && l.category_id && parseFloat(l.amount) > 0);
  const canSubmit = balanced && allLinesComplete && lines.length > 0;

  const facilityById = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const mutation = useMutation({
    mutationFn: async () => {
      // 1. Idempotent wipe of any prior allocations for this txn.
      const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: deposit.id });
      if (prior.length > 0) {
        await Promise.all(prior.map(p => base44.entities.TransactionAllocation.delete(p.id)));
      }

      // 2. Create the new allocation rows (amount stored POSITIVE, like expenses).
      const created = [];
      for (const l of lines) {
        const row = await base44.entities.TransactionAllocation.create({
          bank_transaction_id: deposit.id,
          facility_id: l.facility_id,
          expense_category_id: l.category_id,
          amount: parseFloat(l.amount),
          notes: l.notes || undefined,
        });
        created.push(row);
      }

      // 3. Validate + commit on the server (flips status to 'coded'). If the RPC
      // rejects (e.g. mixed account-types, sum mismatch, or the deposit is
      // already AR-matched), roll back the rows we just created so nothing
      // lingers to pollute Other Income / expense nets.
      let data;
      try {
        const res = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: deposit.id });
        data = res?.data ?? res;
      } catch (e) {
        data = { success: false, error: e?.message };
      }
      if (!data?.success) {
        await Promise.all(created.map(c => base44.entities.TransactionAllocation.delete(c.id).catch(() => {})));
        throw new Error(data?.error || data?.details || "Coding was rejected — no changes saved.");
      }
      return data;
    },
    onSuccess: () => {
      toast({ title: "Deposit coded", description: `${fmt(depositAmount)} coded across ${lines.length} line${lines.length === 1 ? "" : "s"}.` });
      onSuccess();
    },
    onError: (err) => {
      toast({ title: "Could not code deposit", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-emerald-600" />
            Code Deposit — Income or Refund
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              <strong className="text-emerald-700">{fmt(deposit?.amount)}</strong>
              {" · "}{deposit?.transaction_date ? format(parseISO(deposit.transaction_date), "MMM d, yyyy") : "—"}
              {" · "}{depositReference(deposit || {})}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Pick an <strong>income</strong> category for real income (placement / consulting / etc.), the matching{" "}
            <strong>expense</strong> category for a refund — a refund nets that expense down in the reports — or a{" "}
            <strong>non-expense</strong> holding bucket (e.g. 999 Uncategorized) for money whose purpose can't be
            determined, which stays off the P&amp;L.
          </p>
          {unscopedFacilities && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                This deposit has no LLC recorded, so the facility list can't be scoped to one company —{" "}
                <strong>all facilities</strong> are shown. Confirm the facility belongs to the right company before coding.
              </span>
            </p>
          )}

          <div className="space-y-3">
            {lines.map((l, i) => (
              <div key={i} className="border rounded-md p-3 space-y-2 relative">
                {lines.length > 1 && (
                  <Button
                    type="button" variant="ghost" size="icon"
                    className="h-6 w-6 absolute top-2 right-2 text-muted-foreground"
                    onClick={() => removeLine(i)}
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Facility *</Label>
                    <Select value={l.facility_id} onValueChange={v => setLine(i, { facility_id: v })}>
                      <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select facility..." /></SelectTrigger>
                      <SelectContent>
                        {[...facilityOptions].sort((a, b) => (a.name || "").localeCompare(b.name || "")).map(f => (
                          <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Category *</Label>
                    <Select value={l.category_id} onValueChange={v => setLine(i, { category_id: v })}>
                      <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Income, refund, or holding..." /></SelectTrigger>
                      <SelectContent>
                        {incomeExpenseCats.map(c => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.code} — {c.name}
                            <span className={`ml-1 text-[10px] ${accountTypeOf(c) === "income" ? "text-emerald-600" : "text-muted-foreground"}`}>
                              · {accountTypeOf(c) === "income" ? "income" : "refund/expense"}
                            </span>
                          </SelectItem>
                        ))}
                        {nonExpenseCats.length > 0 && (
                          <SelectGroup>
                            <SelectLabel className="text-[11px] uppercase tracking-wide text-muted-foreground border-t border-border mt-1 pt-2">
                              Non-expense
                            </SelectLabel>
                            {nonExpenseCats.map(c => (
                              <SelectItem key={c.id} value={c.id}>
                                {c.code} — {c.name}
                                <span className="ml-1 text-[10px] text-muted-foreground">· non-expense</span>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Amount *</Label>
                    <Input
                      type="number" step="0.01" min="0"
                      value={l.amount}
                      onChange={e => setLine(i, { amount: e.target.value })}
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Note</Label>
                    <Input
                      value={l.notes}
                      onChange={e => setLine(i, { notes: e.target.value })}
                      placeholder="Optional..."
                      className="mt-1 h-8 text-xs"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between">
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={addLine}>
              <Plus className="w-3.5 h-3.5 mr-1" />Split line
            </Button>
            <div className={`text-xs font-medium ${balanced ? "text-emerald-700" : "text-amber-700"}`}>
              Allocated {fmt(totalAllocated)} / {fmt(depositAmount)}
              {!balanced && ` · ${remaining > 0 ? "under" : "over"} by ${fmt(remaining)}`}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!canSubmit || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Coding...</>
              : `Code ${fmt(depositAmount)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Reconcile Deposit dialog ─────────────────────────────────────────────────
// The THIRD money-in disposition: link this deposit (a bank credit) to one or
// MORE ALREADY-POSTED rows whose amounts sum to the deposit — e.g. several checks
// posted on arrival and deposited together, or legacy QuickBooks payments.
//
// CHECK-GROUP AWARE: one physical check can now produce multiple linked rows
// sharing a check_group_id — invoice payment rows (accounting_payment) across one
// or MORE residents PLUS a carved-out PNI deposit row (pni_transaction). A $1,050
// deposit = $1,000 of payments + $50 PNI. The candidate pool therefore includes
// BOTH unlinked payments and live (unreconciled, not-written-off) PNI rows, and
// rows sharing a check_group_id render as ONE selectable card totalling every
// member. Reconcile creates NOTHING client-side: it calls
// reconcile_deposit_to_payments(deposit, payment_ids[], pni_ids[]), which only
// sets bank_transaction_id on each row + flips the deposit to reconciled. No new
// payment, no allocation, no invoice change.
//
// The operator multi-selects cards; a live running total (payments + PNI) must
// equal the deposit (within $0.01) before the Reconcile button enables —
// mirroring the RPC's exact-sum guard so the rule is obvious before the click.
// scoreCandidate drives the per-row HINT badges for a PAYMENT row:
//   (1) exact amount  — |payment.amount| === |deposit.amount| within $0.005
//   (2) check#/ref match — deposit.check_number === payment.reference_number
//   (3) date proximity — deposit deposited 0–14 days AFTER payment_date
//
// It is now a thin adapter over scoreReconcileRow in reconcileGrouping.js — the
// SAME primitive the card ranking uses. Previously this computed a score that
// displayCards then threw away (it sorted newest-first instead), so a $270.43
// deposit dated 2026-03-16 opened on 156 rows led by July payments while the one
// correct row sat far down the list. The number now drives the order, and
// sharing one primitive means a badge can never disagree with the ranking.
function scoreCandidate(payment, deposit) {
  return scoreReconcileRow(
    { amount: payment?.amount, ref: payment?.reference_number, date: payment?.payment_date },
    deposit,
  );
}

// Shown on a DERIVED group card (reconcileGrouping.js derivedGroupKey): members
// tied only by a shared check number + date, never by a recorded check_group_id.
const DERIVED_GROUP_TOOLTIP =
  "These payments share a check number and date but were imported without a check group. " +
  "Expand to confirm they belong together before reconciling.";

function ReconcileDepositDialog({ deposit, residentById, facilityMap, llcLabel, onClose, onSuccess }) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [includeAllLLCs, setIncludeAllLLCs] = useState(false);
  // Multi-select at the CARD level: a card is a lone row (payment or PNI) OR a
  // whole check group. Selected card totals must sum to the deposit (within
  // $0.01) before Reconcile enables.
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  // Which group cards are expanded to reveal their members (display only).
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  // Default NARROWING, not hiding. Both start ON because the unfiltered pool is
  // ~156 rows for a single LLC; unticking restores everything instantly, and a
  // selected card is never narrowed out from under the operator.
  const [nearDateOnly, setNearDateOnly] = useState(true);
  const [atMostDepositOnly, setAtMostDepositOnly] = useState(true);
  // Inline RPC-rejection / transport error, shown in the dialog (kept open).
  const [inlineError, setInlineError] = useState(null);

  const depAmount = Math.abs(Number(deposit?.amount) || 0);
  const scopedLlcId = !includeAllLLCs ? (deposit?.llc_id || undefined) : undefined;

  // Unlinked, non-soft-deleted payments are one half of the candidate pool.
  // Scope to the deposit's LLC by default (clearable via the All-LLCs toggle).
  // bank_transaction_id: null -> PostgREST `.is(col, null)` in the entity adapter.
  // cash_not_deposited: false excludes cash-never-deposited payments — they
  // settle the invoice but will never appear as a bank deposit, so they must
  // never be offered as a deposit-match candidate. (Column is NOT NULL DEFAULT
  // false, so an equality filter is safe; the `cards` re-filter below catches any
  // legacy NULL rows too.)
  const { data: payments = [], isLoading: loadingPayments } = useQuery({
    queryKey: ["reconcile-candidates", deposit?.id, scopedLlcId || "all"],
    queryFn: () => filterAll("AccountingPayment", { bank_transaction_id: null, cash_not_deposited: false, ...(scopedLlcId ? { llc_id: scopedLlcId } : {}) }, "-payment_date"),
    enabled: !!deposit,
  });

  // Live PNI deposits are the other half, and they obey the SAME LLC scope +
  // All-LLCs toggle the payments above do, applied the SAME way: server-side,
  // `llc_id = <deposit's LLC>`. pni_transaction.llc_id is the same `LLC-NNNN`
  // text code as bank_transaction.llc_id, and every live row carries one (it is
  // stamped from resident.llc_id on every insert and the database refuses a
  // live NULL). A row with no LLC is therefore never offered under a scope —
  // Postgres equality excludes NULL, and pniMatchesLlcScope re-applies the same
  // rule client-side below. This replaces the old client-only scope that let a
  // NULL row through as "unattributed": that is how a Legacy Lane (LLC-0006)
  // resident's reimbursement was offered on an Abundant Peace (LLC-0002)
  // deposit. A row that cannot be attributed to a company must not be
  // selectable for reconciliation at all.
  //
  // The server-side guards mirror the RPC's per-row rejections so the dialog can
  // never offer a row that fails on submit: not already linked, not written off,
  // not voided, not soft-deleted, txn_type = 'deposit' (a PURCHASE is money OUT
  // and can never be part of a bank credit), and not cash-not-deposited (the PNI
  // check was cashed and the cash kept — it posts to the resident's PNI ledger
  // but will never appear as a bank deposit, exactly like a cash-not-deposited
  // payment). Nulls -> `.is(col, null)`. The column is NOT NULL DEFAULT false so
  // the equality filter is safe; isLivePniDeposit re-checks it below for any
  // legacy NULL rows.
  const { data: pniRows = [], isLoading: loadingPni } = useQuery({
    queryKey: ["reconcile-pni-candidates", deposit?.id, scopedLlcId || "all"],
    queryFn: () => filterAll("PniTransaction", {
        bank_transaction_id: null,
        written_off_at: null,
        voided_at: null,
        deleted_at: null,
        txn_type: "deposit",
        cash_not_deposited: false,
        ...(scopedLlcId ? { llc_id: scopedLlcId } : {}),
      }, "-transaction_date"),
    enabled: !!deposit,
  });

  const isLoading = loadingPayments || loadingPni;

  const residentName = (rid) => {
    const r = residentById?.[rid];
    if (!r) return "Unknown resident";
    return residentFullName(r) || "Unnamed resident";
  };
  const contextLabel = (p) => {
    const fac = facilityMap?.[p.facility_id];
    // UI label keeps the #NN prefix convention used elsewhere in the queue.
    const facName = fac ? (fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name) : null;
    return facName || llcLabel(p.llc_id);
  };

  // Assemble both candidate lists into selectable CARDS: rows sharing a
  // check_group_id collapse into one group card totalling every member (payments
  // + PNI); ungrouped payment rows that share a (llc, reference, date) triple
  // with another such row collapse into a DERIVED group card (legacy
  // multi-resident checks imported without a check_group_id); everything else
  // renders individually. Defensive re-filter mirrors the
  // query guards (payment not soft-deleted and not cash-not-deposited; PNI live
  // and a deposit per isLivePniDeposit). `!p.cash_not_deposited` also catches any
  // legacy NULL rows the equality filter would miss. The PNI LLC scope is applied
  // in the query AND re-checked here by pniMatchesLlcScope: under a scope a row
  // must carry that exact LLC — a NULL llc_id is excluded, never a wildcard.
  const cards = useMemo(() => {
    const visiblePayments = (payments || []).filter(p => !p.is_soft_deleted && !p.cash_not_deposited);
    const livePni = (pniRows || []).filter(
      t => isLivePniDeposit(t) && pniMatchesLlcScope(t, scopedLlcId),
    );
    return buildReconcileCards({ payments: visiblePayments, pniTransactions: livePni });
  }, [payments, pniRows, scopedLlcId]);

  // RANKED by relevance: score DESC, then smallest absolute date gap, then
  // newest. A group card is scored off its TOTAL, so it competes with a single
  // row on the same footing. See rankReconcileCards.
  const rankedCards = useMemo(() => rankReconcileCards(cards, deposit), [cards, deposit]);

  // The one card confident enough to surface on its own. Two routes, either is
  // enough: a clear score winner by more than 40 points (unchanged), OR the
  // unambiguousMatch rule — the only card at this amount within 2 days with
  // nothing else at this amount within 14. Two plausible candidates still
  // produce NO callout. bestByScore is kept only to label WHICH route fired.
  const bestMatch = useMemo(() => bestReconcileCard(rankedCards), [rankedCards]);
  const bestByScore = useMemo(() => bestReconcileCardByScore(rankedCards), [rankedCards]);

  // Pre-check the best match once per deposit + LLC scope. Never auto-submits,
  // and a deliberate deselect sticks (the ref is not re-armed on re-render).
  const autoCheckedFor = useRef(null);
  useEffect(() => {
    if (!deposit || isLoading) return;
    const key = `${deposit.id}:${includeAllLLCs ? "all" : "scoped"}`;
    if (autoCheckedFor.current === key) return;
    autoCheckedFor.current = key;
    setSelectedKeys(bestMatch ? new Set([bestMatch.card.key]) : new Set());
  }, [deposit, isLoading, includeAllLLCs, bestMatch]);

  const q = search.trim().toLowerCase();
  const cardHaystack = (card) => card.members.map(m => [
    residentName(m.row.resident_id),
    String(m.amount.toFixed(2)),
    m.ref || "",
    m.kind === "payment" ? (m.row.method || "") : "pni",
  ].join(" ")).join(" ").toLowerCase();

  // Narrowing predicates. A SELECTED card always passes both — hiding a row that
  // is contributing to the running total would leave the operator staring at a
  // number they can't account for.
  const passesNear = (r) =>
    selectedKeys.has(r.card.key) || !nearDateOnly || isNearDepositDate(r.card, deposit, NEAR_DATE_DAYS);
  const passesAmount = (r) =>
    selectedKeys.has(r.card.key) || !atMostDepositOnly || isAtMostDeposit(r.card, deposit);

  // Searched set — the base every count below is measured against.
  const searched = useMemo(
    () => (q ? rankedCards.filter(r => cardHaystack(r.card).includes(q)) : rankedCards),
    [rankedCards, q],
  );

  // Marginal suppression counts: how many rows THIS toggle alone is removing
  // from what would otherwise be on screen. Measured against the other toggle's
  // result so the two numbers never double-count the same row.
  const nearHiddenCount = useMemo(
    () => searched.filter(r => passesAmount(r) && !passesNear(r)).length,
    [searched, nearDateOnly, atMostDepositOnly, selectedKeys, deposit],
  );
  const amountHiddenCount = useMemo(
    () => searched.filter(r => passesNear(r) && !passesAmount(r)).length,
    [searched, nearDateOnly, atMostDepositOnly, selectedKeys, deposit],
  );

  // The list: search + narrowing, minus the best match (rendered above it, so it
  // isn't shown twice).
  const displayCards = useMemo(
    () => searched.filter(r => passesNear(r) && passesAmount(r) && r.card.key !== bestMatch?.card.key),
    [searched, nearDateOnly, atMostDepositOnly, selectedKeys, bestMatch, deposit],
  );

  // Running total counts EVERY selected card (over the full, unfiltered set) so
  // the search box hiding a card never drops it from the sum.
  const selectedTotal = useMemo(() => sumSelectedCards(cards, selectedKeys), [cards, selectedKeys]);
  // Invoice-payment vs PNI split of that total. PNI money is a reimbursement of
  // resident purchases, NOT revenue — it creates no allocation and never reaches
  // the P&L — so it is broken out rather than folded into one anonymous number.
  const selectedSplit = useMemo(() => sumSelectedByKind(cards, selectedKeys), [cards, selectedKeys]);
  const selectedRowCount = selectedSplit.paymentRows + selectedSplit.pniRows;
  const isMixed = selectedSplit.paymentRows > 0 && selectedSplit.pniRows > 0;

  // Positive difference => still SHORT; negative => OVER. Match within a penny.
  const difference = depAmount - selectedTotal;
  const isMatch = selectedKeys.size > 0 && isExactSum(depAmount, selectedTotal);

  const toggle = (key) => {
    setInlineError(null);
    setSelectedKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const toggleExpand = (key) => setExpandedGroups(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const mutation = useMutation({
    mutationFn: async ({ paymentIds, pniIds }) => {
      // Reconcile is a pure server-side link. No client-side create/update of
      // payments, PNI rows, allocations, or invoices — the RPC owns all writes +
      // guards. Group-aware RPC: p_payment_ids AND p_pni_transaction_ids (uuid[]).
      const { data, error } = await supabase.rpc("reconcile_deposit_to_payments", {
        p_deposit_id: deposit.id,
        p_payment_ids: paymentIds,
        p_pni_transaction_ids: pniIds,
      });
      if (error) {
        // Transport / permission failure — the RPC never ran. Flag distinctly.
        const e = new Error(error.message || "The reconcile request failed to reach the server. No changes saved.");
        e.transport = true;
        throw e;
      }
      if (!data?.ok) {
        // Business rejection from the RPC (guards). Carry the mismatch numbers.
        const e = new Error(data?.error || "Reconcile was rejected — no changes saved.");
        e.difference = typeof data?.difference === "number" ? data.difference : null;
        throw e;
      }
      return data;
    },
    onMutate: () => setInlineError(null),
    onSuccess: (data) => {
      const linked = data?.rows_linked
        ?? ((data?.payments_linked ?? 0) + (data?.pni_linked ?? 0))
        ?? selectedRowCount;
      const amount = typeof data?.total === "number" ? data.total : selectedTotal;
      const pniTotal = typeof data?.pni_total === "number" ? data.pni_total : selectedSplit.pni;
      toast({
        title: "Deposit reconciled",
        description:
          `${linked} row${linked === 1 ? "" : "s"} linked — ${fmt(amount)}. No new payment created.` +
          (pniTotal > 0 ? ` Includes ${fmt(pniTotal)} PNI reimbursement (no allocation, not income).` : ""),
      });
      onSuccess();
    },
    onError: (err) => {
      // Keep the dialog OPEN and surface the reason inline. Transport failures
      // are labelled distinctly from an RPC business rejection.
      setInlineError({
        message: err.message,
        transport: !!err.transport,
        difference: typeof err.difference === "number" ? err.difference : null,
      });
      if (err.transport) {
        toast({ title: "Could not reconcile", description: err.message, variant: "destructive" });
      }
    },
  });

  // Signed distance from the deposit date, shown muted on every row so the
  // operator can see at a glance that a candidate is four months off. Signed
  // row-minus-deposit (+ = after the deposit), with the direction spelled out in
  // the title so the sign can't be read backwards.
  const gapNote = (rowDate) => {
    if (!deposit?.transaction_date || !rowDate) return null;
    let g;
    try { g = differenceInCalendarDays(parseISO(rowDate), parseISO(deposit.transaction_date)); }
    catch { return null; }
    if (g === null || Number.isNaN(g)) return null;
    if (g === 0) return { label: "same day", title: "Same day as the deposit" };
    const n = Math.abs(g);
    return {
      label: `${g > 0 ? "+" : "−"}${n} day${n === 1 ? "" : "s"}`,
      title: `${n} day${n === 1 ? "" : "s"} ${g > 0 ? "after" : "before"} the deposit date`,
    };
  };

  const renderGapNote = (rowDate) => {
    const note = gapNote(rowDate);
    if (!note) return null;
    return <span className="text-muted-foreground/70" title={note.title}>· {note.label}</span>;
  };

  // A payment member's hint badges + context, shared by single cards and the
  // expanded rows of a group card.
  const paymentMemberBody = (p) => {
    const { exactAmount, checkMatch, dayGap, datedWindow } = scoreCandidate(p, deposit);
    return (
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium truncate">{residentName(p.resident_id)}</span>
            <span className="text-xs text-muted-foreground truncate">— {contextLabel(p)}</span>
          </div>
          <span className={`text-sm font-semibold shrink-0 ${exactAmount ? "text-emerald-700" : "text-foreground"}`}>
            {fmt(p.amount)}
          </span>
        </div>
        <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-muted-foreground">
          <span>{p.payment_date ? format(parseISO(p.payment_date), "MMM d, yyyy") : "—"}</span>
          {renderGapNote(p.payment_date)}
          {p.reference_number && <span>· Ref: {p.reference_number}</span>}
          {p.method && <span>· {p.method}</span>}
          {exactAmount && <Badge className="bg-emerald-100 text-emerald-700 text-[10px]">exact amount</Badge>}
          {checkMatch && <Badge className="bg-emerald-100 text-emerald-700 text-[10px]">check # match</Badge>}
          {datedWindow && dayGap !== null && (
            <Badge className="bg-slate-100 text-slate-600 text-[10px]">deposited +{dayGap}d</Badge>
          )}
          {p.is_legacy_import && <Badge className="bg-amber-100 text-amber-700 text-[10px]">legacy</Badge>}
        </div>
      </div>
    );
  };

  // A PNI member's body — always tagged "PNI" so a carved-out incidental deposit
  // is unmistakable next to invoice payments.
  const pniMemberBody = (t) => (
    <div className="flex-1 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium truncate">{residentName(t.resident_id)}</span>
          <Badge className="bg-violet-100 text-violet-700 text-[10px] shrink-0">PNI reimbursement</Badge>
        </div>
        <span className="text-sm font-semibold shrink-0 text-violet-700">{fmt(t.amount)}</span>
      </div>
      <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-muted-foreground">
        <span>{t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}</span>
        {renderGapNote(t.transaction_date)}
        {(t.reference_number || t.source_name) && <span>· {t.reference_number || t.source_name}</span>}
        {t.payment_method && <span>· {t.payment_method}</span>}
        {t.llc_id
          ? <span>· {llcLabel(t.llc_id)}</span>
          : (
            // Kept in scope because it can't be attributed, not because it
            // belongs here — say so rather than implying it's this deposit's LLC.
            <Badge className="bg-slate-100 text-slate-600 text-[10px]" title="This PNI row has no LLC recorded, so it can't be scoped out. Confirm the resident before linking.">
              no LLC
            </Badge>
          )}
      </div>
    </div>
  );

  const memberBody = (m) => (m.kind === "payment" ? paymentMemberBody(m.row) : pniMemberBody(m.row));

  // A group card: one selectable unit for a whole physical check. Header states
  // the composition; an expander reveals the members.
  //
  // A DERIVED group (card.derived) is the same unit, but inferred at read time:
  // its members share a check number and date and were imported without a
  // check_group_id (legacy multi-resident checks). It is labelled as inferred so
  // the operator expands it to confirm the members belong together before
  // reconciling. Nothing about how it is selected, summed, or submitted differs.
  const renderGroupCard = (card) => {
    const checked = selectedKeys.has(card.key);
    const open = expandedGroups.has(card.key);
    const exact = isExactSum(depAmount, card.total, 0.005);
    const derived = !!card.derived;
    const parts = [];
    if (card.paymentCount > 0) parts.push(`${card.paymentCount} invoice payment${card.paymentCount === 1 ? "" : "s"}`);
    if (card.pniCount > 0) parts.push(`${card.pniCount} PNI`);
    const title = card.ref ? `Check #${card.ref}` : "Check group";
    return (
      <div
        key={card.key}
        className={`border rounded-md transition-colors ${
          checked ? "border-emerald-500 bg-emerald-50/60 ring-1 ring-emerald-500" : "hover:bg-muted/40"
        }`}
      >
        <div className="flex items-start gap-3 p-3">
          <input
            type="checkbox"
            className="mt-1 shrink-0"
            checked={checked}
            onChange={() => toggle(card.key)}
            aria-label={derived ? "Select payments grouped by check number" : "Select whole check group"}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Layers className={`w-3.5 h-3.5 shrink-0 ${derived ? "text-amber-600" : "text-emerald-600"}`} />
                <span className="text-sm font-medium truncate">
                  {derived ? `${title} · grouped by check number` : title}
                </span>
                {derived ? (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span tabIndex={0} className="shrink-0">
                          <Badge className="bg-amber-100 text-amber-800 text-[10px]">inferred group</Badge>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-xs">
                        {DERIVED_GROUP_TOOLTIP}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : (
                  <Badge className="bg-violet-100 text-violet-700 text-[10px] shrink-0">group</Badge>
                )}
              </div>
              <span className={`text-sm font-semibold shrink-0 ${exact ? "text-emerald-700" : "text-foreground"}`}>
                {fmt(card.total)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 mt-1">
              <span className="text-xs text-muted-foreground">{parts.join(" + ")}</span>
              <button
                type="button"
                className="inline-flex items-center gap-0.5 text-xs text-emerald-700 hover:underline"
                onClick={() => toggleExpand(card.key)}
              >
                {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                {open ? "Hide" : "Show"} {card.members.length} member{card.members.length === 1 ? "" : "s"}
              </button>
            </div>
          </div>
        </div>
        {open && (
          <div className="border-t bg-muted/20 px-3 py-2 space-y-2">
            {card.members.map(m => (
              <div key={`${m.kind}:${m.id}`} className="flex items-start gap-3 rounded-md border bg-white p-2">
                {m.kind === "pni"
                  ? <Wallet className="w-3.5 h-3.5 text-violet-600 mt-0.5 shrink-0" />
                  : <Link2 className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />}
                {memberBody(m)}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  // A single (ungrouped) card: a lone payment or a lone PNI row, click-to-select.
  const renderSingleCard = (card) => {
    const checked = selectedKeys.has(card.key);
    const isPni = card.kind === "pni";
    return (
      <label
        key={card.key}
        className={`flex items-start gap-3 border rounded-md p-3 cursor-pointer transition-colors ${
          checked
            ? "border-emerald-500 bg-emerald-50/60 ring-1 ring-emerald-500"
            : isPni ? "border-l-4 border-l-violet-400 hover:bg-violet-50/40" : "hover:bg-muted/40"
        }`}
      >
        <input type="checkbox" className="mt-1 shrink-0" checked={checked} onChange={() => toggle(card.key)} />
        {/* Same wallet marker the expanded group members carry, so a lone PNI row
            reads as PNI at a glance and not as another invoice payment. */}
        {isPni && <Wallet className="w-3.5 h-3.5 text-violet-600 mt-0.5 shrink-0" />}
        {memberBody(card.member)}
      </label>
    );
  };

  const renderCard = (card) => (card.type === "group" ? renderGroupCard(card) : renderSingleCard(card));

  return (
    <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-emerald-600" />
            Reconcile Deposit — Link to Posted Payments / PNI
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              <strong className="text-emerald-700">{fmt(deposit?.amount)}</strong>
              {" · "}{deposit?.transaction_date ? format(parseISO(deposit.transaction_date), "MMM d, yyyy") : "—"}
              {" · "}{depositReference(deposit || {})}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            This deposit is the bank-side confirmation of money that was{" "}
            <strong>already posted</strong> (a check posted on arrival, or a legacy import).
            One physical check can cover invoice payment(s) <strong>and</strong> a PNI deposit —
            those rows are grouped into a single card. Linking creates{" "}
            <strong>no new payment</strong> and does not change any invoice.
          </p>

          {/* Manual search fallback */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                /* Typing the amount is the fastest path through a 156-row pool
                   and nothing used to say so. */
                placeholder="Search by resident, amount (e.g. 270.43), or check #"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground whitespace-nowrap cursor-pointer">
              <input
                type="checkbox"
                checked={includeAllLLCs}
                onChange={e => { setIncludeAllLLCs(e.target.checked); setSelectedKeys(new Set()); setInlineError(null); }}
              />
              All LLCs
            </label>
          </div>

          {/* Default NARROWING, not hiding. Each toggle states what it is
              suppressing; unticking restores those rows instantly. Nothing is
              ever permanently excluded. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={nearDateOnly}
                onChange={e => setNearDateOnly(e.target.checked)}
              />
              Near this date (±{NEAR_DATE_DAYS} days)
              {nearDateOnly && nearHiddenCount > 0 && (
                <span className="text-muted-foreground/70">· {nearHiddenCount} hidden</span>
              )}
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={atMostDepositOnly}
                onChange={e => setAtMostDepositOnly(e.target.checked)}
              />
              This amount or smaller
              {atMostDepositOnly && amountHiddenCount > 0 && (
                <span className="text-muted-foreground/70">· {amountHiddenCount} hidden</span>
              )}
            </label>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div>
              {/* Best match — one card: a clear score winner by more than 40
                  points, OR the only card at this amount within 2 days with no
                  other same-amount card inside 14 (unambiguousMatch).
                  Pre-checked, NEVER auto-submitted. Two plausible candidates
                  show nothing here: ambiguity is safe, a confident wrong answer
                  is not. It is omitted from the list below so it appears once. */}
              {bestMatch && (
                <div className="mb-3">
                  <Label className="text-xs text-emerald-700 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Best match — check it before you reconcile
                    {!bestByScore && (
                      <span className="font-normal text-muted-foreground">
                        · only card at this amount within {UNAMBIGUOUS_NEAR_DAYS} days, none other within {UNAMBIGUOUS_CLEAR_DAYS}
                      </span>
                    )}
                  </Label>
                  <div className="mt-1.5 rounded-md ring-1 ring-emerald-300 bg-emerald-50/40 p-1">
                    {renderCard(bestMatch.card)}
                  </div>
                </div>
              )}

              <Label className="text-xs text-muted-foreground">
                {bestMatch ? "Other candidates" : `Select rows totaling ${fmt(depAmount)}`}
              </Label>
              <div className="space-y-2 mt-2">
                {displayCards.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-4 border rounded-md bg-muted/20">
                    {bestMatch
                      ? "No other candidates in view."
                      : <>No unlinked payments or PNI{q ? " for this search" : ""}.</>}
                    {(nearHiddenCount > 0 || amountHiddenCount > 0) &&
                      " Untick a narrowing option above to see more."}
                    {!includeAllLLCs && " Try enabling “All LLCs” or searching."}
                  </p>
                ) : (
                  displayCards.map(r => renderCard(r.card))
                )}
              </div>
            </div>
          )}

          {/* Live running total — the exact-match rule made visible before submit. */}
          <div className={`rounded-md border px-3 py-2 text-sm flex items-center justify-between gap-2 ${
            isMatch ? "border-emerald-500 bg-emerald-50" : "bg-muted/30"
          }`}>
            <span className="text-muted-foreground">
              {/* Composition first: "Invoices $1,402.61 + PNI $41.46 = $1,444.07"
                  when the selection mixes the two, so a PNI reconcile can never
                  be mistaken for an ordinary invoice reconcile. */}
              {isMixed ? (
                <>
                  Invoices <strong className="text-foreground">{fmt(selectedSplit.payments)}</strong>
                  {" + "}
                  <span className="text-violet-700 font-semibold">PNI {fmt(selectedSplit.pni)}</span>
                  {" = "}
                  <strong className="text-foreground">{fmt(selectedTotal)}</strong>
                </>
              ) : selectedSplit.pniRows > 0 ? (
                <>
                  <span className="text-violet-700 font-semibold">PNI {fmt(selectedSplit.pni)}</span>
                  {" of "}
                  <strong className="text-foreground">{fmt(depAmount)}</strong>
                </>
              ) : (
                <>
                  Selected: <strong className="text-foreground">{fmt(selectedTotal)}</strong> of{" "}
                  <strong className="text-foreground">{fmt(depAmount)}</strong>
                </>
              )}
              {selectedRowCount > 0 && (
                <span className="text-muted-foreground"> · {selectedRowCount} row{selectedRowCount === 1 ? "" : "s"}</span>
              )}
            </span>
            {selectedKeys.size === 0 ? (
              <span className="text-muted-foreground">Select rows totaling {fmt(depAmount)}</span>
            ) : isMatch ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4" /> Exact match
              </span>
            ) : difference > 0 ? (
              <span className="text-amber-700 font-medium">Short by {fmt(difference)}</span>
            ) : (
              <span className="text-red-700 font-medium">Over by {fmt(difference)}</span>
            )}
          </div>

          {/* Say out loud what the PNI half of the money IS — a reimbursement of
              resident purchases, not revenue. No allocation is written, so it
              never lands on the P&L. */}
          {selectedSplit.pniRows > 0 && (
            <p className="flex items-start gap-1.5 text-xs text-violet-700 bg-violet-50 border border-violet-200 rounded px-3 py-2">
              <Wallet className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                {fmt(selectedSplit.pni)} of this deposit is a <strong>PNI reimbursement</strong>{" "}
                ({selectedSplit.pniRows} row{selectedSplit.pniRows === 1 ? "" : "s"}) — resident personal-needs
                money paid back, not income. It posts no allocation and never reaches the P&amp;L.
              </span>
            </p>
          )}

          {/* Inline error — dialog stays open on an RPC rejection / transport error. */}
          {inlineError && (
            <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
              <p className="font-medium">
                {inlineError.transport ? "Reconcile didn’t run — no changes saved." : "Reconcile was rejected — no changes saved."}
              </p>
              <p className="text-xs mt-0.5">{inlineError.message}</p>
              {typeof inlineError.difference === "number" && (
                <p className="text-xs mt-0.5">
                  Off by {fmt(inlineError.difference)} — the selected rows don’t equal the deposit.
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!isMatch || mutation.isPending}
            onClick={() => mutation.mutate(collectSelectedIds(cards, selectedKeys))}
          >
            {mutation.isPending
              ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Linking...</>
              : selectedRowCount > 1 ? `Reconcile ${selectedRowCount} rows` : "Reconcile"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function DepositMatching() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState("");
  // Persisted filters (see FILTER_STORAGE_KEY). Open-only defaults ON — the
  // queue's job is the unresolved deposits; coded/reconciled rows are history.
  const [llcFilter, setLlcFilter] = useState(() => loadStoredFilters().llcFilter || "all");
  const [openOnly, setOpenOnly] = useState(() => loadStoredFilters().openOnly !== false);
  // "Next step" filter — narrows the queue to the deposits that need one action.
  const [nextStepFilter, setNextStepFilter] = useState(() => {
    const v = loadStoredFilters().nextStepFilter;
    return v && NEXT_STEP_ORDER.includes(v) ? v : "all";
  });
  // Column sort, persisted with the other filters. Guarded against a stale /
  // hand-edited localStorage value.
  const [sortKey, setSortKey] = useState(() => {
    const v = loadStoredFilters().sortKey;
    return SORT_KEYS.has(v) ? v : DEFAULT_SORT.sortKey;
  });
  const [sortDir, setSortDir] = useState(() => {
    const v = loadStoredFilters().sortDir;
    return v === "asc" || v === "desc" ? v : DEFAULT_SORT.sortDir;
  });
  // AR-match flow: deposit → RANKED CANDIDATE INVOICES → posting dialog.
  // Step 1 used to be a Select listing every resident in the building, with no
  // hint of who a $1,444.07 deposit was for; invoices only appeared in step 2,
  // after an unguided guess. Step 1 is now CandidateInvoiceDialog, and the
  // resident Select survives only as an explicit fallback (residentPickerOpen).
  const [matchDeposit, setMatchDeposit] = useState(null);
  const [residentPickerOpen, setResidentPickerOpen] = useState(false);
  const [residentId, setResidentId] = useState("");
  // Invoices chosen in step 1, pre-allocated in PostPaymentSplitDialog. Held in
  // state so its identity is stable — the dialog's reset effect depends on it.
  const [prefillInvoices, setPrefillInvoices] = useState(null);
  // Income/refund coding flow.
  const [codeDeposit, setCodeDeposit] = useState(null);
  // Reconcile flow: link a deposit to an ALREADY-POSTED payment.
  const [reconcileDeposit, setReconcileDeposit] = useState(null);
  // Payer-lump flow: apply one lump deposit across many invoices. batchInvoices
  // null => the dialog discovers open MasterCare invoices itself (legacy path);
  // an array => that exact set, as picked in step 1.
  const [batchDeposit, setBatchDeposit] = useState(null);
  const [batchInvoices, setBatchInvoices] = useState(null);
  // Which panel is showing: the working queue, or the review-and-approve batch
  // of deposits whose match is not in doubt. Never persisted — the batch is a
  // deliberate act each visit.
  const [view, setView] = useState("queue");

  useEffect(() => {
    try {
      window.localStorage.setItem(
        FILTER_STORAGE_KEY,
        JSON.stringify({ llcFilter, openOnly, nextStepFilter, sortKey, sortDir }),
      );
    } catch {
      // Private-mode / quota failures are not worth breaking the page over.
    }
  }, [llcFilter, openOnly, nextStepFilter, sortKey, sortDir]);

  // Credit deposits in any of the three relevant states so resolved deposits stay
  // visible with their state (the hard-block affordance), not just the open ones.
  //
  // This used to be ONE unpaginated 2000-row filter() call. The adapter maps a
  // 3-arg filter() to .limit(), and PostgREST hard-caps a request at 1000 rows,
  // so the page silently received 1000 — and because the query was not
  // direction-filtered, most of that budget went to DEBITS that
  // isDepositTransaction then threw away client-side. Only 209 of 475 open
  // deposits ever reached the browser, and everything older than ~Mar 18 was
  // invisible. Two fixes: credits are selected in the DB (direction is NOT NULL
  // and CHECK-constrained, so an equality filter is exact — the client-side
  // isDepositTransaction below stays the authority regardless), and the read is
  // paginated to completion.
  const { data: queue = EMPTY_QUEUE, isLoading } = useQuery({
    queryKey: ["bank-transactions", "deposit-queue"],
    queryFn: async () => {
      const depositQuery = {
        status: { $in: ["pending_coding", "coded", "reconciled"] },
        direction: "credit",
      };
      const [{ rows, cappedOut }, total] = await Promise.all([
        fetchAllDeposits(depositQuery),
        // Counted with the SAME filter as the fetch, so `loaded` and `total`
        // stay comparable and the truncation guard means what it says.
        base44.entities.BankTransaction.count(depositQuery),
      ]);
      return { transactions: rows, loaded: rows.length, total, cappedOut };
    },
  });
  const pending = queue.transactions;

  // Every deposit id that has a live link row (bank_payment_match, a live
  // accounting_payment, or a live PNI row). Drives the matched/open state in
  // place of the drifted has_matched_payments flag. Keyed under
  // "bank-transactions" so every existing invalidation of the queue refreshes
  // it too.
  const { data: linkedIds = EMPTY_LINKS, isLoading: linksLoading } = useQuery({
    queryKey: ["bank-transactions", "deposit-match-links"],
    queryFn: fetchLinkedDepositIds,
  });

  // Says so out loud rather than quietly showing a partial queue — the exact
  // failure this paginated fetch exists to end.
  const isTruncated = !isLoading && (queue.cappedOut || queue.loaded < queue.total);

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: payerAliases = [] } = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  const { data: bankAccounts = [] } = useQuery({ queryKey: ["bank-accounts", "all"], queryFn: () => base44.entities.BankAccount.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const { data: allCategories = [] } = useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => filterAll("ExpenseCategory", { active: true }, "code"),
  });
  // All allocations → which deposits are already coded (have allocation rows).
  const { data: allocations = [] } = useQuery({
    queryKey: ["transaction-allocations", "all"],
    queryFn: () => listAll("TransactionAllocation", ""),
  });

  // Candidate pool for the "Ready to reconcile" count + list. Read at page level
  // so the tab can carry its count; the batch RE-READS it fresh at run time.
  const { data: pool = EMPTY_POOL, isLoading: poolLoading } = useQuery({
    queryKey: ["ready-reconcile-pool"],
    queryFn: fetchReconcilePool,
  });

  // Open/overdue invoices for the "Match to invoice" next-step hint. One bulk
  // read at page level; the values are computed client-side in a single memo.
  const { data: openInvoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ["deposit-next-step-invoices"],
    queryFn: fetchOpenInvoices,
  });

  // Open invoices for the resident chosen in the match flow.
  const { data: residentInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const residentById = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bankAccountById = useMemo(() => Object.fromEntries(bankAccounts.map(b => [b.id, b])), [bankAccounts]);
  const codedTxIds = useMemo(() => new Set(allocations.map(a => a.bank_transaction_id)), [allocations]);
  // Categories codeable for a deposit: income (real income) + expense (refunds).
  // non_expense (9xx) is excluded — those are transfers/AR-settlement, not coding targets.
  // Income (real other-income), expense (refunds net an expense down), AND
  // non-expense holding buckets (999 Uncategorized and the other 9xx codes) are
  // all valid homes for a deposit — the server permits any of them on a credit.
  // Non-expense used to be filtered out here, so 999 was unreachable even though
  // it exists precisely for a deposit whose purpose can't be determined; the
  // CodeDepositDialog groups it under its own heading.
  const codeableCategories = useMemo(() => {
    const seen = new Map();
    allCategories
      .filter(c => { const t = accountTypeOf(c); return t === "income" || t === "expense" || t === "non_expense"; })
      .forEach(c => { const k = `${c.code}-${c.name}`.toLowerCase(); if (!seen.has(k)) seen.set(k, c); });
    return [...seen.values()].sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [allCategories]);

  const llcLabel = useMemo(() => {
    const byCode = new Map();
    llcs.forEach(l => { byCode.set(l.llc_id, l); byCode.set(l.id, l); });
    // DBA when the LLC has one, else the legal name (shared convention).
    return (id) => (id ? llcShortName(byCode.get(id) || id) : "—");
  }, [llcs]);

  const sortedResidents = useMemo(
    () => [...residents].sort((a, b) =>
      `${a.last_name || ""} ${a.first_name || ""}`.trim().localeCompare(`${b.last_name || ""} ${b.first_name || ""}`.trim())
    ),
    [residents]
  );

  // Every loaded credit deposit, before any filter.
  const allDeposits = useMemo(() => pending.filter(t => isDepositTransaction(t)), [pending]);

  // The LLC filter as a predicate, shared by the queue and the batch. Records
  // store the canonical custom llc_id (CLAUDE.md §3 rule 3); match an entity id
  // on either side defensively, same as Expense Coding.
  const matchesLlc = useMemo(() => {
    const filterLlc = llcFilter === "all"
      ? null
      : llcs.find(l => l.llc_id === llcFilter || l.id === llcFilter);
    return (t) => {
      if (llcFilter === "all") return true;
      if (t.llc_id === llcFilter) return true;
      const rowLlc = llcs.find(l => l.llc_id === t.llc_id || l.id === t.llc_id);
      return !!filterLlc && !!rowLlc && filterLlc.id === rowLlc.id;
    };
  }, [llcFilter, llcs]);

  // The LLC-scoped queue: the ONE base the page header, the "Showing X of Y"
  // line, the visible list and the Ready-to-reconcile batch all derive from.
  // The header used to count off the unfiltered, company-wide set, so with one
  // LLC selected it still read "1,425 unresolved · $5.29M" and "of 1,742" while
  // the list below showed that LLC only.
  const llcDeposits = useMemo(() => allDeposits.filter(matchesLlc), [allDeposits, matchesLlc]);
  const llcOpenDeposits = useMemo(
    () => llcDeposits.filter(t => depositState(t, codedTxIds, linkedIds) === "open"),
    [llcDeposits, codedTxIds, linkedIds]
  );
  const llcOpenTotal = useMemo(
    () => llcOpenDeposits.reduce((s, t) => s + Math.abs(t.amount || 0), 0),
    [llcOpenDeposits]
  );

  // ── Next-step hint ────────────────────────────────────────────────────────
  // Reuse the SAME pool the Ready-to-reconcile planner loaded (payments + live
  // PNI) plus the open-invoice read above, indexed once, then classify every
  // loaded deposit in ONE memo. No per-row query. The value is only meaningful
  // for OPEN deposits — a coded/matched/reconciled deposit is already resolved,
  // so it carries no next step (shown as "—", never counted, never filtered in).
  const nextStepReady = !poolLoading && !invoicesLoading;
  const reconcileIndex = useMemo(() => buildReconcileIndex(pool), [pool]);
  const invoiceIndex = useMemo(() => buildInvoiceBalanceIndex(openInvoices), [openInvoices]);
  const nextStepById = useMemo(() => {
    const map = new Map();
    if (!nextStepReady) return map;
    for (const t of allDeposits) {
      if (depositState(t, codedTxIds, linkedIds) !== "open") continue;
      map.set(t.id, computeNextStep(t, { reconcileIndex, invoiceIndex }));
    }
    return map;
  }, [allDeposits, codedTxIds, linkedIds, reconcileIndex, invoiceIndex, nextStepReady]);

  // Everything EXCEPT the next-step filter: LLC → state → text search. This is
  // the base the dropdown counts are measured against, so "Reconcile (46)" says
  // how many the operator would see if they picked it, given the other filters.
  const filteredBeforeNextStep = useMemo(() => {
    const q = search.trim().toLowerCase();
    return llcDeposits
      .filter(t => !openOnly || depositState(t, codedTxIds, linkedIds) === "open")
      .filter(t => !q
        || (t.description || "").toLowerCase().includes(q)
        || (t.vendor_name || "").toLowerCase().includes(q)
        || (t.check_number || "").toLowerCase().includes(q));
  }, [llcDeposits, search, openOnly, codedTxIds, linkedIds]);

  const nextStepCounts = useMemo(() => {
    const counts = emptyNextStepCounts();
    for (const t of filteredBeforeNextStep) {
      const step = nextStepById.get(t.id);
      if (step) counts[step] += 1;
    }
    return counts;
  }, [filteredBeforeNextStep, nextStepById]);

  // The visible list: the base above, narrowed by the next-step filter. While
  // the pool/invoices are still loading the filter is a no-op — nothing is ever
  // hidden on incomplete data.
  const deposits = useMemo(() => {
    if (nextStepFilter === "all" || !nextStepReady) return filteredBeforeNextStep;
    return filteredBeforeNextStep.filter(t => nextStepById.get(t.id) === nextStepFilter);
  }, [filteredBeforeNextStep, nextStepFilter, nextStepReady, nextStepById]);

  // Sorted for display only — every filter above is order-independent, so the
  // sort never changes which rows show, just their order.
  const sortedDeposits = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    const keyVal = (t) => {
      switch (sortKey) {
        case "amount": return Math.abs(Number(t.amount) || 0);
        case "description": return (t.description || "").toLowerCase();
        case "llc": return (llcLabel(t.llc_id) || "").toLowerCase();
        case "status": return STATUS_RANK[depositState(t, codedTxIds, linkedIds)] ?? 0;
        case "date":
        default: return t.transaction_date || "";
      }
    };
    return [...deposits].sort((a, b) => {
      const va = keyVal(a);
      const vb = keyVal(b);
      let cmp;
      if (typeof va === "number" && typeof vb === "number") cmp = va - vb;
      else cmp = String(va).localeCompare(String(vb));
      if (cmp !== 0) return dir * cmp;
      // Stable tiebreak: newest date first, then id.
      const da = a.transaction_date || "";
      const db = b.transaction_date || "";
      if (da !== db) return da < db ? 1 : -1;
      return String(a.id).localeCompare(String(b.id));
    });
  }, [deposits, sortKey, sortDir, llcLabel, codedTxIds, linkedIds]);

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Numbers and dates read best largest/newest-first on first click; text
      // reads best A→Z.
      setSortDir(key === "date" || key === "amount" ? "desc" : "asc");
    }
  };

  // A clickable, sortable column header with a direction indicator on the active
  // column and a faint idle glyph on the others.
  const SortHeader = ({ column, children, className = "", align = "left" }) => {
    const active = sortKey === column;
    return (
      <TableHead className={className}>
        <button
          type="button"
          onClick={() => toggleSort(column)}
          aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
          className={`inline-flex items-center gap-1 hover:text-foreground transition-colors ${
            active ? "text-foreground font-medium" : ""
          } ${align === "right" ? "flex-row-reverse" : ""}`}
        >
          <span>{children}</span>
          {active
            ? (sortDir === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)
            : <ArrowUpDown className="w-3 h-3 opacity-30" />}
        </button>
      </TableHead>
    );
  };

  // "Ready to reconcile": every OPEN deposit in the current LLC filter (the text
  // search and Open-only toggle do not apply — the batch is about the queue,
  // not the view) that has an unambiguous match in its own LLC, plus every
  // balanced identical cluster. The deposits list must be COMPLETE for the
  // scope: a cluster's D is counted from it.
  const readyItems = useMemo(
    () => planReadyToReconcile({
      deposits: llcOpenDeposits,
      payments: pool.payments,
      pniTransactions: pool.pniTransactions,
    }),
    [llcOpenDeposits, pool],
  );

  // Open subtotal for what's on screen — what the operator is actually working
  // through once they've narrowed to one LLC.
  const viewOpenDeposits = useMemo(
    () => deposits.filter(t => depositState(t, codedTxIds, linkedIds) === "open"),
    [deposits, codedTxIds, linkedIds]
  );
  const viewOpenTotal = useMemo(
    () => viewOpenDeposits.reduce((s, t) => s + Math.abs(t.amount || 0), 0),
    [viewOpenDeposits]
  );
  const isNarrowed = deposits.length !== llcDeposits.length;
  const hasActiveFilters = llcFilter !== "all" || openOnly || !!search.trim() || nextStepFilter !== "all";

  const selectedResident = useMemo(
    () => residents.find(r => r.id === residentId) || null,
    [residents, residentId]
  );

  const startMatch = (deposit) => {
    // Friendly pre-check mirroring the DB guard: an already-coded deposit cannot
    // be AR-matched. Surface a clean message instead of a raw DB error.
    if (depositState(deposit, codedTxIds, linkedIds) === "coded") {
      toast({
        title: "Already coded",
        description: "This deposit is coded to income/expense. Reverse the coding before matching it to invoices.",
        variant: "destructive",
      });
      return;
    }
    setMatchDeposit(deposit);
    setResidentPickerOpen(false);
    setResidentId("");
    setPrefillInvoices(null);
  };

  const closeMatch = () => {
    setMatchDeposit(null);
    setResidentPickerOpen(false);
    setResidentId("");
    setPrefillInvoices(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
  };

  // Step 1 → step 2, single resident: every selected invoice names the same
  // resident, so the existing PostPaymentSplitDialog handles it unchanged — it
  // just opens with those invoices already allocated.
  const pickCandidateResident = (rid, invoices) => {
    setPrefillInvoices(invoices);
    setResidentId(rid);
  };

  // Step 1 → step 2, multiple residents: one deposit spanning residents is a
  // payer lump by definition. Hand the chosen set to the lump dialog.
  const pickCandidateLump = (invoices) => {
    setBatchInvoices(invoices);
    setBatchDeposit(matchDeposit);
    setMatchDeposit(null);
    setResidentPickerOpen(false);
    setResidentId("");
    setPrefillInvoices(null);
  };

  // Wrong-door handoff. The candidate picker warns when unlinked payments
  // already exist in this LLC near the deposit date — posting through Match to
  // Invoice would create a SECOND payment for money already recorded. This
  // takes the operator straight to Reconcile with the same deposit.
  const switchToReconcile = () => {
    if (!matchDeposit) return;
    const deposit = matchDeposit;
    setMatchDeposit(null);
    setResidentPickerOpen(false);
    setResidentId("");
    setPrefillInvoices(null);
    setReconcileDeposit(deposit);
  };

  const closeCode = () => setCodeDeposit(null);
  const onCodeSuccess = () => {
    setCodeDeposit(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
  };

  const closeReconcile = () => setReconcileDeposit(null);
  const onReconcileSuccess = () => {
    setReconcileDeposit(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["accounting-payments"] });
    qc.invalidateQueries({ queryKey: ["reconcile-candidates"] });
    qc.invalidateQueries({ queryKey: ["reconcile-pni-candidates"] });
    // The candidate picker's reconcile-first hint counts these same unlinked rows.
    qc.invalidateQueries({ queryKey: ["candidate-unlinked-payments"] });
    qc.invalidateQueries({ queryKey: ["pni-transactions"] });
    qc.invalidateQueries({ queryKey: ["ready-reconcile-pool"] });
  };

  // ── "Ready to reconcile" batch plumbing ─────────────────────────────────
  // ONE call of the EXISTING RPC per deposit — the same call the dialog makes,
  // so every guard in reconcile_deposit_to_payments runs for every deposit.
  // Throws on transport error; returns the RPC's jsonb (ok:false = rejection).
  const reconcileOne = async (deposit, { paymentIds, pniIds }) => {
    const { data, error } = await supabase.rpc("reconcile_deposit_to_payments", {
      p_deposit_id: deposit.id,
      p_payment_ids: paymentIds,
      p_pni_transaction_ids: pniIds,
    });
    if (error) throw new Error(error.message || "The reconcile request failed to reach the server. No changes saved.");
    return data;
  };
  // Fresh state of the selected deposits at run start, in chunks so the `in`
  // clause stays a sane URL length.
  const loadDepositsById = async (ids) => {
    const out = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await base44.entities.BankTransaction.filter({ id: { $in: chunk } }, "-transaction_date", chunk.length);
      out.push(...rows);
    }
    // Fresh link rows too, so the batch's "still open?" pre-check reads the
    // real matches rather than the cached flag alone.
    const links = await fetchLinkedDepositIds();
    return out.map(d => ({ ...d, is_linked: links.has(d.id) }));
  };
  const onBatchRunComplete = ({ succeeded = [], failed = [] } = {}) => {
    if (succeeded.length > 0) {
      const total = succeeded.reduce((s, r) => s + (Number(r.result?.total) || r.item.amount), 0);
      toast({
        title: `${succeeded.length} deposit${succeeded.length === 1 ? "" : "s"} reconciled`,
        description: `${fmt(total)} linked to posted rows. No new payments created.` +
          (failed.length > 0 ? ` ${failed.length} not reconciled — see the summary.` : ""),
      });
    } else if (failed.length > 0) {
      toast({ title: "No deposits reconciled", description: `${failed.length} could not be linked — see the summary.`, variant: "destructive" });
    }
    onReconcileSuccess();
  };
  const openReconcileFromBatch = (deposit) => setReconcileDeposit(deposit);

  // MasterCare lump from inside the fallback picker: no chosen set, so the
  // dialog discovers the open MasterCare invoices itself (unchanged behaviour).
  const startBatch = () => {
    if (!matchDeposit) return;
    setBatchInvoices(null);
    setBatchDeposit(matchDeposit);
    setMatchDeposit(null);
    setResidentPickerOpen(false);
    setResidentId("");
    setPrefillInvoices(null);
  };
  // Same, straight off the row — the lump path used to be reachable ONLY by
  // opening Match to Invoice and ignoring the resident dropdown, i.e. invisible
  // to anyone who didn't already know it was there. 70 open deposits are lumps.
  const startRowBatch = (deposit) => {
    if (depositState(deposit, codedTxIds, linkedIds) === "coded") {
      toast({
        title: "Already coded",
        description: "This deposit is coded to income/expense. Reverse the coding before matching it to invoices.",
        variant: "destructive",
      });
      return;
    }
    setBatchInvoices(null);
    setBatchDeposit(deposit);
  };
  const closeBatch = () => { setBatchDeposit(null); setBatchInvoices(null); };
  const onBatchSuccess = () => {
    setBatchDeposit(null);
    setBatchInvoices(null);
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
    qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    qc.invalidateQueries({ queryKey: ["accounting-payments"] });
    qc.invalidateQueries({ queryKey: ["candidate-invoices"] });
  };

  // Un-reconcile: unlink the deposit from its payment(s) WITHOUT deleting them.
  // The RPC clears payment.bank_transaction_id and returns the deposit to
  // pending_coding so it re-enters the open queue.
  const unreconcileMutation = useMutation({
    mutationFn: async (deposit) => {
      const res = await base44.functions.invoke("unreconcileDeposit", { deposit_id: deposit.id });
      const data = res?.data ?? res;
      if (!data?.ok) throw new Error(data?.error || "Un-reconcile failed.");
      return data;
    },
    onSuccess: (data) => {
      toast({
        title: "Deposit un-reconciled",
        description: `${data?.payments_unlinked ?? 0} payment(s) unlinked (not deleted). Deposit returned to the queue.`,
      });
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
    },
    onError: (err) => toast({ title: "Could not un-reconcile", description: err.message, variant: "destructive" }),
  });

  const handleUnreconcile = (deposit) => {
    if (window.confirm("Un-reconcile this deposit? This unlinks it from the posted payment(s) — the payment is NOT deleted — and returns the deposit to the queue.")) {
      unreconcileMutation.mutate(deposit);
    }
  };

  return (
    <div>
      <PageHeader
        title="Deposit Matching"
        description={
          isLoading || linksLoading
            ? "Loading deposits…"
            : `${llcOpenDeposits.length.toLocaleString()} unresolved deposit${llcOpenDeposits.length === 1 ? "" : "s"}${llcFilter !== "all" ? ` in ${llcLabel(llcFilter)}` : ""} · ${fmt(llcOpenTotal)} incoming`
        }
      />

      {isTruncated && (
        <div className="mb-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            Only {queue.loaded.toLocaleString()} of {queue.total.toLocaleString()} deposits loaded.
            The filters and search below cover the loaded rows only — reload the page before working
            the queue, so older deposits aren't quietly left behind.
          </span>
        </div>
      )}

      <div className="flex flex-wrap gap-3 mb-4">
        <Select value={llcFilter} onValueChange={setLlcFilter}>
          <SelectTrigger className="w-52 h-8 text-xs"><SelectValue placeholder="All LLCs" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {/* Emit canonical custom llc_id (CLAUDE.md §3 rule 3); the filter logic above also accepts entity-id format defensively. */}
            {[...llcs].sort((a, b) => llcShortName(a).localeCompare(llcShortName(b))).map(l => (
              <SelectItem key={l.id} value={l.llc_id || l.id}>{l.llc_id || l.id} — {llcShortName(l)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          onClick={() => setOpenOnly(v => !v)}
          aria-pressed={openOnly}
          className={`px-3 h-8 rounded-md text-xs font-medium transition-colors border ${
            openOnly
              ? "bg-emerald-100 border-emerald-300 text-emerald-700"
              : "bg-background border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          Open only
        </button>
        <Select value={nextStepFilter} onValueChange={setNextStepFilter}>
          <SelectTrigger className="w-56 h-8 text-xs"><SelectValue placeholder="Next step" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All next steps</SelectItem>
            {NEXT_STEP_ORDER.map(step => (
              <SelectItem key={step} value={step}>
                {NEXT_STEP_LABELS[step]}{" "}({nextStepReady ? nextStepCounts[step].toLocaleString() : "…"})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search description, vendor, or check #..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
      </div>

      <Tabs value={view} onValueChange={setView} className="mb-3">
        <TabsList>
          <TabsTrigger value="queue">Queue</TabsTrigger>
          <TabsTrigger value="ready" className="gap-1.5">
            <Sparkles className="w-3.5 h-3.5" />
            Ready to reconcile ({isLoading || poolLoading || linksLoading ? "…" : countReadyDeposits(readyItems).toLocaleString()})
          </TabsTrigger>
          <TabsTrigger value="mastercare">MasterCare</TabsTrigger>
        </TabsList>
      </Tabs>

      {view === "mastercare" && (
        <Card>
          <CardContent className="p-4">
            <MasterCareDepositsPanel llcLabel={llcLabel} />
          </CardContent>
        </Card>
      )}

      {view === "ready" && (
        <Card>
          <CardContent className="p-4">
            <ReadyToReconcilePanel
              items={readyItems}
              isLoading={isLoading || poolLoading || linksLoading}
              residentById={residentById}
              llcLabel={llcLabel}
              loadPool={fetchReconcilePool}
              loadDeposits={loadDepositsById}
              reconcile={reconcileOne}
              onRunComplete={onBatchRunComplete}
              onOpenReconcile={openReconcileFromBatch}
            />
          </CardContent>
        </Card>
      )}

      {view === "queue" && !isLoading && !linksLoading && allDeposits.length > 0 && (
        <div className="mb-3 text-xs text-muted-foreground">
          {isNarrowed
            ? `Showing ${deposits.length.toLocaleString()} of ${llcDeposits.length.toLocaleString()} deposits${llcFilter !== "all" ? ` in ${llcLabel(llcFilter)}` : ""}`
            : `Showing all ${llcDeposits.length.toLocaleString()} deposits${llcFilter !== "all" ? ` in ${llcLabel(llcFilter)}` : ""}`}
          {viewOpenDeposits.length > 0 && (
            <> · <span className="font-medium text-foreground">{fmt(viewOpenTotal)}</span> unresolved in view</>
          )}
        </div>
      )}

      {view === "queue" && (
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : deposits.length === 0 ? (
            <EmptyState
              icon={ArrowDownToLine}
              title={allDeposits.length > 0 && hasActiveFilters ? "No deposits match these filters" : "No deposits"}
              description={
                allDeposits.length > 0 && hasActiveFilters
                  ? "Try a different LLC, clear the search, or switch off “Open only” to include coded and reconciled deposits."
                  : "Incoming deposits to match to invoices or code as income/refunds will appear here."
              }
            />
          ) : (
            <TooltipProvider>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortHeader column="date">Date</SortHeader>
                  <SortHeader column="amount" className="text-right" align="right">Amount</SortHeader>
                  <SortHeader column="description">Description / Reference</SortHeader>
                  <TableHead>Next step</TableHead>
                  <SortHeader column="status">Status</SortHeader>
                  <TableHead>Source Account</TableHead>
                  <SortHeader column="llc">LLC</SortHeader>
                  <TableHead className="w-80">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedDeposits.map(t => {
                  const ba = bankAccountById[t.bank_account_id];
                  const state = depositState(t, codedTxIds, linkedIds);
                  const nextStep = nextStepById.get(t.id);
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-sm text-emerald-600">
                        +{fmt(t.amount)}
                      </TableCell>
                      <TableCell className="text-sm max-w-xs">
                        <div className="truncate">{t.description || "—"}</div>
                        {/* check_number is the only reference column on
                            bank_transaction — the old `|| t.external_id`
                            fallback named a column that doesn't exist. */}
                        {t.check_number && (
                          <div className="text-xs text-muted-foreground truncate">
                            Ref: {t.check_number}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {/* Quiet hint, not an instruction — the operator still
                            opens the dialog and decides. Resolved deposits and
                            still-loading data carry no step. */}
                        {!nextStepReady ? (
                          <span className="text-xs text-muted-foreground">…</span>
                        ) : nextStep ? (
                          <Badge className={`text-[10px] font-normal ${NEXT_STEP_BADGE[nextStep]}`}>
                            {NEXT_STEP_LABELS[nextStep]}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge className={`text-xs ${STATUS_BADGE[state]}`}>{STATUS_LABEL[state]}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {/* bank_account stores last_four, not account_number. */}
                        {ba?.account_name || (ba?.last_four ? `••••${ba.last_four}` : "—")}
                      </TableCell>
                      <TableCell className="text-sm">{llcLabel(t.llc_id)}</TableCell>
                      <TableCell>
                        {state === "ar_matched" ? (
                          <div className="flex items-center gap-2">
                            <Badge className="bg-emerald-100 text-emerald-700 text-xs">Matched / Reconciled</Badge>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => handleUnreconcile(t)}
                              disabled={unreconcileMutation.isPending}
                            >
                              <Unlink className="w-3 h-3 mr-1" />Un-reconcile
                            </Button>
                          </div>
                        ) : state === "coded" ? (
                          <div className="flex items-center gap-2">
                            <Badge className="bg-blue-100 text-blue-700 text-xs">Coded</Badge>
                            <Tooltip>
                              {/* A disabled button fires no pointer events, so the
                                  trigger has to be a wrapper element. */}
                              <TooltipTrigger asChild>
                                <span tabIndex={0}>
                                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled>Match</Button>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                Already coded to income/expense. Reverse the coding before matching to invoices.
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  size="sm"
                                  className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                                  onClick={() => setReconcileDeposit(t)}
                                >
                                  <Link2 className="w-3 h-3 mr-1" />Reconcile
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                The payment was already entered (check posted on arrival, or a legacy import).
                                Links this bank deposit to those existing payment rows. Creates nothing and
                                changes no invoice.
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => startMatch(t)}
                                >
                                  Match to Invoice
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                The payment has not been entered yet. Finds the open invoice(s) this deposit
                                pays, creates the payment(s), and reduces the invoice balance.
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => startRowBatch(t)}
                                >
                                  <Layers className="w-3 h-3 mr-1" />Payer lump
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                One ACH covering many residents. Allocate it across multiple invoices.
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs"
                                  onClick={() => setCodeDeposit(t)}
                                >
                                  Code
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                Not a resident payment. Books this deposit as other income
                                (placement/consulting) or as a refund that nets an expense category down.
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </TooltipProvider>
          )}
        </CardContent>
      </Card>
      )}

      {/* AR-match — Step 1: the RANKED candidate invoices for this deposit. */}
      {matchDeposit && !residentPickerOpen && !residentId && (
        <CandidateInvoiceDialog
          deposit={matchDeposit}
          residentById={residentById}
          facilityMap={facilityMap}
          payerAliases={payerAliases}
          llcLabel={llcLabel}
          onPickResident={pickCandidateResident}
          onPickLump={pickCandidateLump}
          onFallback={() => setResidentPickerOpen(true)}
          onUseReconcile={switchToReconcile}
          onClose={closeMatch}
        />
      )}

      {/* AR-match — Step 1 FALLBACK: the original resident Select, kept behind
          the "Can't find it? Pick by resident" link so nothing regresses. */}
      <Dialog
        open={!!matchDeposit && residentPickerOpen && !residentId}
        onOpenChange={(o) => { if (!o) closeMatch(); }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
              Match Deposit — Select Resident
            </DialogTitle>
          </DialogHeader>
          {matchDeposit && (
            <div className="space-y-4 py-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  <strong className="text-emerald-700">{fmt(matchDeposit.amount)}</strong>
                  {" · "}{matchDeposit.transaction_date ? format(parseISO(matchDeposit.transaction_date), "MMM d, yyyy") : "—"}
                  {" · "}{depositReference(matchDeposit)}
                </span>
              </div>
              <div>
                <Label>Resident</Label>
                <Select value={residentId} onValueChange={setResidentId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select the resident this deposit pays..." />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedResidents.map(r => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.last_name}, {[r.first_name, r.middle_name].filter(Boolean).join(" ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Next, allocate the full deposit across this resident's open invoices.
                </p>
              </div>

              <div className="border-t pt-3">
                <p className="text-xs text-muted-foreground mb-2">
                  Or, for a payer lump (e.g. one MasterCare ACH covering many residents):
                </p>
                <Button variant="outline" className="w-full justify-start gap-2" onClick={startBatch}>
                  <Layers className="w-4 h-4 text-emerald-600" />
                  Match across payer (MasterCare lump)
                </Button>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setResidentPickerOpen(false)}>← Back to candidates</Button>
            <Button variant="outline" onClick={closeMatch}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AR-match — Step 2: the shared posting engine (#252), unchanged. When
          step 1 picked invoices, they arrive pre-allocated. */}
      {matchDeposit && residentId && (
        <PostPaymentSplitDialog
          open={!!matchDeposit && !!residentId}
          onOpenChange={(o) => { if (!o) closeMatch(); }}
          residentId={residentId}
          resident={selectedResident}
          invoices={residentInvoices}
          facilityMap={facilityMap}
          payerAliases={payerAliases}
          bankTransaction={matchDeposit}
          prefillInvoices={prefillInvoices}
        />
      )}

      {/* Income / refund coding. */}
      {codeDeposit && (
        <CodeDepositDialog
          deposit={codeDeposit}
          facilities={facilities}
          categories={codeableCategories}
          onClose={closeCode}
          onSuccess={onCodeSuccess}
        />
      )}

      {/* Reconcile — link to an already-posted payment (creates nothing). */}
      {reconcileDeposit && (
        <ReconcileDepositDialog
          deposit={reconcileDeposit}
          residentById={residentById}
          facilityMap={facilityMap}
          llcLabel={llcLabel}
          onClose={closeReconcile}
          onSuccess={onReconcileSuccess}
        />
      )}

      {/* Payer lump — apply one deposit across many invoices. `invoices` null
          => the dialog finds the open MasterCare invoices itself. */}
      {batchDeposit && (
        <PayerLumpBatchDialog
          open={!!batchDeposit}
          onOpenChange={(o) => { if (!o) closeBatch(); }}
          deposit={batchDeposit}
          payerAliases={payerAliases}
          facilityMap={facilityMap}
          residentById={residentById}
          llcLabel={llcLabel}
          invoices={batchInvoices}
          onSuccess={onBatchSuccess}
        />
      )}
    </div>
  );
}
