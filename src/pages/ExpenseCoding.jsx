import StaffPicker from "@/components/common/StaffPicker";
import { listAll, filterAll, monthDateRange } from "@/lib/paginatedFetch";
import React, { useMemo, useState, useEffect, useRef, useCallback } from "react";
import { todayLA } from "@/lib/dateLA";
import { pendingCountsByLlc, buildLlcCountRows } from "@/lib/pendingCountsByLlc";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Search, Paperclip, Code2, Plus, Minus, CheckCircle2, AlertTriangle, Upload, FileText, X, Layers, Loader2, Link2, Wand2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import VendorCombobox, { vendorLabel } from "@/components/finance/VendorCombobox";
import CategoryPicker from "@/components/common/CategoryPicker";
import { findRegisterMatchesForTransaction, clearCheck } from "@/lib/checkClearingMatch";
import { byResidentName, byFacilityOrder, facilityOptionsForTransaction, matchVendorRuleForTransaction, resolveRuleVendorLink } from "@/lib/codingSort";
import { PENDING_CODING_STATUS } from "@/lib/codingQueue";
import { buildManualOnlyChecker } from "@/lib/manualOnlyAccounts";
import { llcShortName } from "@/lib/llcLabel";
import { buildCompanyLevelChecker, COMPANY_LEVEL_VALUE, facilityIdFromPick } from "@/lib/companyLevelCoding";
import { ALL_ACCOUNTS, bankAccountLabel, activeAccountsForLlc, shouldShowBankAccountFilter, countRowsByAccount, applyBankAccountFilter } from "@/lib/bankAccountFilter";
import { isDepositTransaction } from "@/lib/financeUtils";
import { isGiftCard1099Category, isGiftCard1099CategoryId, giftCardRowMissingWorker, allocationsHaveGiftCardWorkerGap } from "@/lib/contractorWelfare";
import { allocationIsPniEligible, findPniMatchesForAllocation } from "@/lib/pniMatching";
import {
  TRANSPORTATION_CODE,
  WORKER_ADVANCE_CODE,
  WORKER_ADVANCE_NAME,
  advanceAllocation,
  advanceAllocationNoWorker,
  buildRideSuggestion,
  categoryIdByCode,
  isRideChargeTransaction,
  rideLinkIsStillValid,
  transportationAllocation,
} from "@/lib/rideAdvanceMatch";
import { fetchRideChargePool, fetchRideDeductions, linkRideAdvance } from "@/lib/rideAdvanceMatchApi";
import RideAdvanceSuggestion from "@/components/finance/RideAdvanceSuggestion";
import RideAdvanceRecodeQueue from "@/components/finance/RideAdvanceRecodeQueue";
import ReturnedDepositDialog from "@/components/finance/ReturnedDepositDialog";
import { looksLikeReturnedItem } from "@/lib/returnedDeposit";
import { requireResidentLlcId } from "@/lib/pniResidentLlc";
import PniMatchDialog from "@/components/finance/PniMatchDialog";
import {
  DEFAULT_MATCH_TYPE,
  DUPLICATE_RULE_MESSAGE,
  applyVendorRules,
  describeApplyResult,
  MANUAL_ONLY_SKIP_REASON,
  findRuleForPattern,
  isDuplicateRuleError,
  normalizeRulePattern,
} from "@/lib/vendorRules";
import { previewCensusSplit, splitTransactionByCensus } from "@/lib/censusSplit";
import {
  buildCheckRegisterIndex,
  classifyPendingRow,
  codeTransactionFromVendorRule,
  codeTransactionFromCheckRegister,
} from "@/lib/expenseCodingGroups";
import { ChevronDown, ChevronRight } from "lucide-react";
import ReceiptLink from "@/components/billing/ReceiptLink";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Stable identity for the query's default value, so `useQuery`'s fallback isn't a
// fresh object on every render (which would re-run every downstream useMemo).
const EMPTY_QUEUE = { transactions: [], loadedPending: 0, pendingTotal: 0 };

// Read EVERY row matching `query` from bank_transaction via the ONE shared
// pagination helper (src/lib/paginatedFetch.js) — never a local offset-loop.
// The query is always SCOPED (an LLC and/or a month, applied in the database),
// see the queue query in ExpenseCoding below.
async function fetchAllPending(query) {
  return filterAll("BankTransaction", query, "-transaction_date");
}

// The last 24 calendar months, newest first, as yyyy-MM, anchored on today in
// Pacific time (todayLA) so the list never jumps a month early in the evening.
function recentMonthOptions(count = 24) {
  const [y, m] = todayLA().split("-").map(Number);
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ value, label: format(new Date(d.getUTCFullYear(), d.getUTCMonth(), 1), "MMM yyyy") });
  }
  return out;
}

// How many rows each queue section draws before a "Show more" row. Rows past
// this are still loaded, searched, counted and covered by select-all / bulk
// code; they just aren't turned into DOM until asked for. Drawing every row of
// a 5,000-row queue at once (each with a checkbox, badges and a button) is
// what froze the tab.
const SECTION_RENDER_STEP = 100;

// Optional UUID columns (facility_id, expense_category_id, resident_id,
// staff_id) reject "" — Postgres raises "invalid input syntax for type uuid".
// Unselected / "None" pickers hold "" or null; normalize both to a real NULL
// before the row hits Supabase.
const toUuidOrNull = (v) => (v == null || String(v).trim() === "" ? null : v);

// Build coding allocation rows from a matched check_register entry. Most legacy
// checks carry no allocations jsonb — only a single vendor_id + category_id — so
// fall back to one row seeded from category_id, with the facility left to the
// modal's LLC default (checks store no facility in the legacy shape). When the
// check DOES carry an allocations split, replay it verbatim (its facilities are
// already scoped to the same LLC as the transaction). staff_id has no analog on
// a check row, so it's always null.
function allocationsFromCheck(check, defaultFacilityId, txAmount) {
  if (Array.isArray(check.allocations) && check.allocations.length > 0) {
    return check.allocations.map((a) => ({
      facility_id: a.facility_id || defaultFacilityId || "",
      expense_category_id: a.expense_category_id || "",
      resident_id: a.resident_id || null,
      staff_id: null,
      amount: Number(a.amount) || 0,
      notes: a.notes || "",
    }));
  }
  return [
    {
      facility_id: defaultFacilityId || "",
      expense_category_id: check.category_id || "",
      resident_id: null,
      staff_id: null,
      amount: txAmount,
      notes: check.memo || "",
    },
  ];
}

// Preview panel for "Split across homes by census" — shown next to (in place
// of) the manual Facility picker once the toggle is on. Calls
// census_by_facility (via previewCensusSplit) and computes the SAME rounding
// the split_transaction_by_census RPC will apply server-side (see
// src/lib/censusSplit.js) so the coder sees the real dollar amounts before
// saving — never just raw census counts.
function CensusSplitPreview({ llcId, month, totalAmount, categoryId }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["census-split-preview", llcId, month, totalAmount],
    queryFn: () => previewCensusSplit({ llcId, month, totalAmount }),
    enabled: !!llcId && !!month && totalAmount > 0,
  });

  if (!llcId) {
    return <p className="text-xs text-muted-foreground">No LLC could be determined for this transaction.</p>;
  }
  if (isLoading) {
    return <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />Loading census…</p>;
  }
  if (error) {
    return <p className="text-xs text-red-600">{error.message}</p>;
  }
  if (!data?.ok || !data.rows.length) {
    return (
      <div className="p-3 rounded-md bg-red-50 text-red-700 text-xs flex items-start gap-2">
        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        {data?.reason || "No census data available — cannot split by census."}
      </div>
    );
  }
  if (!categoryId) {
    return <p className="text-xs text-amber-600">Select a category above to code this split.</p>;
  }
  return (
    <div className="space-y-1.5">
      {data.rows.map((r) => (
        <div key={r.facility_id} className="flex items-center justify-between text-xs px-3 py-1.5 rounded-md bg-muted/30">
          <span className="truncate">
            {r.facility_name} <span className="text-muted-foreground">· {r.resident_count} of {data.totalResidents} residents</span>
          </span>
          <span className="font-semibold shrink-0 ml-2">{fmt(r.amount)}</span>
        </div>
      ))}
    </div>
  );
}

function NotesDialog({ isOpen, notes, onClose, onSave }) {
  const [value, setValue] = useState(notes || "");
  
  useEffect(() => {
    setValue(notes || "");
  }, [notes, isOpen]);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Edit Notes</DialogTitle>
        </DialogHeader>
        <Textarea value={value} onChange={e => setValue(e.target.value)} placeholder="Who / what / why? For meals, list who it was for and the business reason." className="min-h-24" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { onSave(value); onClose(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// companyLevelLabel: flagged company — first dropdown option is the company itself (blank home).
// hideFacility: zero-home company — no home dropdown at all (blank home).
export function AllocationRow({ alloc, categories, facilities, residents, staff, onChange, onRemove, companyLevelLabel = null, hideFacility = false }) {
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const selectedFacility = facilities.find(f => f.id === alloc.facility_id);
  // Gift-card / cash (1099-reportable) allocations MUST name the worker the
  // gift card was for, so the amount can roll into that worker's 1099.
  const selectedCategory = categories.find(c => c.id === alloc.expense_category_id);
  const needsWorker = isGiftCard1099Category(selectedCategory);
  const workerMissing = giftCardRowMissingWorker(categories, alloc);
  const sortedFacilities = [...facilities].sort(byFacilityOrder);
  const sortedResidents = [...residents].sort(byResidentName);

  // expense_category is GLOBAL (no llc/status column — column is `active`); the
  // fetch already returns active rows. CategoryPicker dedupes by code+name and
  // puts them in numeric code order (see src/lib/categoryPickerMatch.js).

  return (
    <>
      <div className="space-y-3 p-4 border border-border rounded-md bg-muted/20">
        <div className="grid grid-cols-2 gap-4">
          {!hideFacility && (
          <div>
            <Label className="text-xs mb-2 block font-semibold">Facility</Label>
            <Select
              value={companyLevelLabel ? (alloc.facility_id || COMPANY_LEVEL_VALUE) : (alloc.facility_id || "")}
              onValueChange={v => onChange({ ...alloc, facility_id: facilityIdFromPick(v) || "" })}
            >
              <SelectTrigger className="h-9 text-sm">
                <SelectValue placeholder="Select facility">
                  {selectedFacility ? selectedFacility.name : (companyLevelLabel || "Select facility")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {companyLevelLabel && <SelectItem value={COMPANY_LEVEL_VALUE}>{companyLevelLabel}</SelectItem>}
                {sortedFacilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          )}
          <div>
            <Label className="text-xs mb-2 block font-semibold">Category</Label>
            <CategoryPicker
              value={alloc.expense_category_id || ""}
              onChange={v => onChange({ ...alloc, expense_category_id: v })}
              categories={categories}
              buttonClassName="h-9 text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs mb-2 block font-semibold">Resident (Optional)</Label>
            <Select
              value={alloc.resident_id || "none"}
              onValueChange={v => onChange({ ...alloc, resident_id: v === "none" ? null : v, staff_id: v !== "none" ? null : alloc.staff_id })}
            >
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="None" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {sortedResidents.map(r => <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className={`text-xs mb-2 block font-semibold ${needsWorker ? (workerMissing ? "text-red-600" : "text-foreground") : ""}`}>
              Staff / Contractor {needsWorker ? "(Required for 1099)" : "(Optional)"}
            </Label>
            <StaffPicker
              value={alloc.staff_id || null}
              onChange={v => onChange({ ...alloc, staff_id: v, resident_id: v ? null : alloc.resident_id })}
              staff={staff}
              buttonClassName={`h-9 text-sm ${workerMissing ? "border-red-400 ring-1 ring-red-300" : ""}`}
            />
            {workerMissing && (
              <p className="text-[11px] text-red-600 mt-1">
                Gift card/cash is 1099-reportable — select the worker it was for.
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2 sm:col-span-1">
            <Label className="text-xs mb-2 block font-semibold">Amount</Label>
            <Input
              type="number"
              step="any"
              min="0"
              placeholder="0.00"
              className="h-9 text-sm"
              value={alloc.amount === 0 ? "" : alloc.amount}
              onChange={e => onChange({ ...alloc, amount: e.target.value === "" ? 0 : parseFloat(e.target.value) || 0 })}
            />
          </div>
        </div>

        <div className="flex gap-2 pt-1">
          <Button size="sm" variant="outline" className="gap-2" onClick={() => setNotesDialogOpen(true)}>
            <FileText className="w-4 h-4" />
            Notes
          </Button>
          <Button size="sm" variant="outline" className="gap-2 text-destructive hover:text-destructive" onClick={onRemove}>
            <Minus className="w-4 h-4" />
            Delete
          </Button>
        </div>
      </div>
      <NotesDialog
        isOpen={notesDialogOpen}
        notes={alloc.notes}
        onClose={() => setNotesDialogOpen(false)}
        onSave={text => onChange({ ...alloc, notes: text })}
      />
    </>
  );
}

// Inline "remember this payee" popup, offered right after a transaction is
// coded by hand.
//
// It used to write ONLY match_pattern + category_id. Without `vendor_id` the
// rule could suggest a category but never identify the payee, so the coding
// modal re-asked for the vendor on every single transaction from that payee —
// exactly the thing the bookkeeper thought they were switching off by saying
// "yes, create a rule". It now saves the vendor selected in the modal, trims
// the pattern to satisfy the DB CHECK constraint, and pins match_type so the
// row collides with uq_vendor_rule_pattern instead of quietly creating a
// near-duplicate under a different type.
//
// Duplicate handling: a 23505 from uq_vendor_rule_pattern is NOT surfaced as a
// raw Postgres error. The dialog flips to a second state naming the existing
// rule and offering to update it in place.
function CreateRuleDialog({ vendorName, vendorId, categoryId, categories, isOpen, onClose, onCreated }) {
  const { toast } = useToast();
  // The rule we collided with (or found up front) — drives the "update
  // instead?" state. Cleared whenever the dialog is reopened.
  const [conflict, setConflict] = useState(null);
  const pattern = normalizeRulePattern(vendorName);

  useEffect(() => {
    if (!isOpen) setConflict(null);
  }, [isOpen]);

  const categoryLabel = (id) => {
    const c = (categories || []).find(x => x.id === id);
    if (!c) return "—";
    return c.code ? `${c.code} - ${c.name}` : c.name;
  };

  const saveRuleMutation = useMutation({
    // mode: "create" (first attempt) | "update" (user accepted the offer)
    mutationFn: async (mode) => {
      if (!pattern) throw new Error("This transaction has no vendor name to build a rule from.");

      if (mode === "update") {
        const target = conflict;
        if (!target) throw new Error("Could not find the existing rule to update.");
        // Repoint the existing rule ONLY. match_pattern and match_type are left
        // exactly as they are: they are the unique-index key, and rewriting
        // them (e.g. re-casing "COSTCO" to "Costco" because that's how the
        // coder typed it) changes nothing about matching — both the RPC and the
        // client matcher are case-insensitive — while risking a fresh collision.
        await base44.entities.VendorRule.update(target.id, {
          category_id: categoryId,
          vendor_id: vendorId || null,
        });
        return { updated: true };
      }

      try {
        await base44.entities.VendorRule.create({
          match_pattern: pattern,
          match_type: DEFAULT_MATCH_TYPE,
          category_id: categoryId,
          // THE FIX: carry the vendor picked in the coding modal onto the rule,
          // so apply_vendor_rules can stamp payee_vendor_id on future matches.
          vendor_id: vendorId || null,
          active: true,
        });
        return { updated: false };
      } catch (err) {
        if (!isDuplicateRuleError(err)) throw err;
        // Re-read (the colliding row may have been created by someone else, or
        // in another tab, after this modal's rule list was fetched) and offer to
        // update it rather than failing with a raw constraint error.
        const fresh = await listAll("VendorRule", "-created_date").catch(() => []);
        const existing = findRuleForPattern(fresh, pattern, DEFAULT_MATCH_TYPE);
        if (!existing) throw new Error(`${DUPLICATE_RULE_MESSAGE}.`);
        return { conflict: existing };
      }
    },
    onSuccess: (res) => {
      if (res?.conflict) {
        setConflict(res.conflict);
        return; // stay open in the "update instead?" state
      }
      toast({ title: res?.updated ? "Vendor rule updated" : "Vendor rule created" });
      onCreated();
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const pending = saveRuleMutation.isPending;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{conflict ? DUPLICATE_RULE_MESSAGE : "Create Vendor Rule?"}</DialogTitle>
          <DialogDescription>
            {conflict ? (
              <>
                "{pattern}" already has a rule pointing at{" "}
                <strong>{categoryLabel(conflict.category_id)}</strong>. Update it to{" "}
                <strong>{categoryLabel(categoryId)}</strong>
                {vendorId ? " and link the vendor you just picked" : ""}?
              </>
            ) : (
              <>Auto-apply this category for "{pattern}" in the future?</>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            {conflict ? "Keep existing" : "Skip"}
          </Button>
          <Button
            onClick={() => saveRuleMutation.mutate(conflict ? "update" : "create")}
            disabled={pending}
          >
            {pending
              ? (conflict ? "Updating..." : "Creating...")
              : (conflict ? "Update Rule" : "Create Rule")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CodingModal({ transaction, categories, facilities, residents, staff, llcId, companyLevelInfo, onClose, onSaved }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef(null);
  const [vendorName, setVendorName] = useState(transaction.vendor_name || "");
  const [payeeVendorId, setPayeeVendorId] = useState(transaction.payee_vendor_id || null);
  const [receiptUrl, setReceiptUrl] = useState(transaction.receipt_url || "");
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  
  // Scope the Facility picker to the transaction's LLC. Every imported
  // transaction carries its account's llc_id, and each facility carries the
  // matching LLC code — so the coder only sees this LLC's facilities. When that
  // LLC has exactly one facility, autoFacilityId pre-selects it (no scrolling);
  // when zero match (blank llc_id), facilityOptions falls back to the full list.
  const { options: facilityOptions, autoFacilityId } = useMemo(
    () => facilityOptionsForTransaction(facilities, transaction),
    [facilities, transaction]
  );

  // Pre-select facility: the single LLC facility when there is one, else the
  // transaction's own facility_id (auto-assigned from BankAccount) if present.
  // Company-level companies (flagged, or zero homes): blank home, never a rule's
  // home, never a census split. Flagged companies keep the home dropdown with the
  // company itself as the first option; zero-home companies show no dropdown.
  const companyLevelRow = !!companyLevelInfo?.isCompanyLevel(llcId);
  const companyFlagged = !!companyLevelInfo?.isFlagged(llcId);
  const companyLevelLabel = companyLevelRow && companyFlagged ? companyLevelInfo.label(llcId) : null;
  const defaultFacilityId = companyLevelRow ? "" : (autoFacilityId || transaction.facility_id || "");

  const [allocations, setAllocations] = useState([
    { 
      facility_id: defaultFacilityId, 
      expense_category_id: "", 
      resident_id: null,
      staff_id: null, 
      amount: Math.abs(transaction.amount || 0), 
      notes: "" 
    }
  ]);
  const [showRuleDialog, setShowRuleDialog] = useState(false);
  const [ruleVendor, setRuleVendor] = useState("");
  const [ruleVendorId, setRuleVendorId] = useState(null);
  const [ruleCategoryId, setRuleCategoryId] = useState("");

  // "Split across homes by census" — an alternative to the manual Facility
  // picker/allocation rows, for expenses that can't be tied to one home
  // (Walmart, consulting fees, etc.). Only offered when the transaction's LLC
  // has more than one facility (a single-home company just assigns directly).
  const [censusSplitMode, setCensusSplitMode] = useState(false);
  const [censusCategoryId, setCensusCategoryId] = useState("");
  const llcHasMultipleFacilities = facilityOptions.length > 1 && !companyLevelRow;
  const txAmountForCensus = Math.abs(transaction.amount || 0);
  // Same cache key as CensusSplitPreview below — this is a read of the same
  // query, used only to gate the Save button on "census data exists".
  const { data: censusPreviewForGate } = useQuery({
    queryKey: ["census-split-preview", llcId, transaction.transaction_date, txAmountForCensus],
    queryFn: () => previewCensusSplit({ llcId, month: transaction.transaction_date, totalAmount: txAmountForCensus }),
    enabled: censusSplitMode && !!llcId && !!transaction.transaction_date && txAmountForCensus > 0,
  });
  const censusSplitReady = censusSplitMode && !!censusCategoryId && !!censusPreviewForGate?.ok;

  const totalAllocated = allocations.reduce((s, a) => s + (a.amount || 0), 0);
  const txAmount = Math.abs(transaction.amount || 0);
  const remaining = Math.round((txAmount - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const giftCardWorkerGap = allocationsHaveGiftCardWorkerGap(categories, allocations);

  // PNI (resident-reimbursable) match check — save-time flow.
  //
  // An allocation coded to a resident under "Reimbursable - Resident" may
  // correspond to a hand-entered pni_transaction purchase row that is not yet
  // linked to any bank transaction (pni_transaction.bank_transaction_id is
  // null on all 209 existing rows today). Before saving, each such row is
  // resolved to exactly one of: Link an existing match, Create a new PNI
  // purchase (explicit opt-in only), or Cancel (save with no PNI link).
  // Decisions are keyed by a signature of (resident, category, amount) rather
  // than array index, so editing a row's resident/category/amount after a
  // decision was made invalidates that decision automatically instead of
  // silently carrying a stale Link/Create choice onto different money.
  function pniRowSignature(alloc) {
    return `${alloc?.resident_id || ""}|${alloc?.expense_category_id || ""}|${Number(alloc?.amount) || 0}`;
  }
  const [pniDecisions, setPniDecisions] = useState({});
  const [pniDialogIndex, setPniDialogIndex] = useState(null);
  const [pniDialogCandidates, setPniDialogCandidates] = useState([]);
  const [pendingSaveAfterPni, setPendingSaveAfterPni] = useState(false);

  const { data: pniTransactionsForResidents = [] } = useQuery({
    queryKey: ["pni-transactions-for-coding"],
    queryFn: () => listAll("PniTransaction", "-transaction_date"),
    enabled: allocations.some(a => allocationIsPniEligible(categories, a)),
  });

  // Index of the next allocation row still needing a PNI decision, or -1.
  function nextUnresolvedPniIndex(allocs, decisions) {
    return allocs.findIndex((a) => allocationIsPniEligible(categories, a) && !decisions[pniRowSignature(a)]);
  }

  // Open the dialog for allocation row `idx`, computing candidates fresh.
  function openPniDialogFor(idx) {
    const alloc = allocations[idx];
    const matches = findPniMatchesForAllocation(pniTransactionsForResidents, {
      residentId: alloc.resident_id,
      amount: alloc.amount,
      transactionDate: transaction.transaction_date,
    });
    setPniDialogCandidates(matches);
    setPniDialogIndex(idx);
  }

  // Save button entry point: resolve PNI rows one at a time before the actual
  // write. Called again after each dialog resolution until every eligible row
  // has a decision, then the real save fires.
  function handleSaveClick() {
    const idx = nextUnresolvedPniIndex(allocations, pniDecisions);
    if (idx >= 0) {
      setPendingSaveAfterPni(true);
      openPniDialogFor(idx);
      return;
    }
    saveMutation.mutate();
  }

  function handlePniResolve(result) {
    const idx = pniDialogIndex;
    const sig = pniRowSignature(allocations[idx]);
    setPniDialogIndex(null);
    if (result.type === "cancel") {
      // Explicit cancel: mark this row "skip" so we don't ask again for the
      // same unedited row, and do NOT proceed to save automatically — the
      // accountant may still want to change the row.
      setPniDecisions(prev => ({ ...prev, [sig]: { type: "skip" } }));
      setPendingSaveAfterPni(false);
      return;
    }
    setPniDecisions(prev => ({ ...prev, [sig]: result }));
    // Leave chaining to the effect below (pniDecisions has just changed, and
    // this closure's `pniDecisions` is stale) — it re-evaluates on the next
    // render once the new decision is actually in state.
  }

  // Chains through remaining PNI-eligible rows once a save has been kicked
  // off, then fires the real save mutation when every row has a decision.
  useEffect(() => {
    if (!pendingSaveAfterPni || pniDialogIndex !== null) return;
    const idx = nextUnresolvedPniIndex(allocations, pniDecisions);
    if (idx >= 0) {
      openPniDialogFor(idx);
    } else {
      setPendingSaveAfterPni(false);
      saveMutation.mutate();
    }
  }, [pendingSaveAfterPni, pniDecisions, pniDialogIndex]);

  const { data: vendorRules = [] } = useQuery({ queryKey: ["vendor-rules"], queryFn: () => base44.entities.VendorRule.list() });

  // Vendors — shares VendorCombobox's cache key so we resolve a vendor's display
  // name (for a rule match or a matched check) without a second fetch.
  //
  // Declared HERE, above the rule auto-suggest effect, because `vendors.length`
  // is one of that effect's dependencies: a dep array is evaluated during render,
  // at the useEffect call, so a `const` declared further down would be read
  // before initialization (TDZ ReferenceError). Referencing it only inside an
  // effect BODY would be fine — in a dep array it is not.
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors", "coding-combobox"],
    queryFn: async () => {
      const all = await listAll("Vendor", "display_name");
      return all; // every vendor, inactive included: same cache as VendorCombobox
    },
  });
  const vendorById = useMemo(() => Object.fromEntries(vendors.map((v) => [v.id, v])), [vendors]);

  // Auto-suggest from vendor rules (preserves default facility).
  //
  // Applies the FULL rule, not just its category. A matched rule contributes:
  //   · category_id  → the allocation's expense category
  //   · vendor_id    → payee_vendor_id + a clean vendor_name (this used to be
  //                    dropped: every rule carries a vendor_id, yet the Vendor
  //                    field still opened on "Select vendor…")
  //   · vendor.staff_id → the allocation's staff_id, for an ACTIVE 1099
  //                    contractor only (see resolveRuleVendorLink)
  // Facility deliberately still comes from defaultFacilityId — every live rule
  // has facility_id NULL, so the LLC's single-facility auto-select is the real
  // source and `match.facility_id ||` is just a forward-compatible fallback.
  //
  // TWO REFS, NOT ONE: the vendor + staff lists can settle AFTER the rules do,
  // and the category prefill must not wait on them (a failed vendors fetch would
  // then leave the coder with nothing). So the first pass applies immediately
  // with whatever resolved, and a single later pass patches the staff hop in
  // once the lists land — patching the one suggested row rather than resetting
  // the array, so a split the coder already started is left alone. `ruleComplete`
  // latches as soon as the hop can't improve, so this never loops.
  const ruleApplied = useRef(false);
  const ruleComplete = useRef(false);
  useEffect(() => {
    if (ruleComplete.current) return;
    if (!vendorRules.length) return;
    // A check-register match is more specific (exact amount + payee + date) than a
    // name-pattern rule — never let a late-resolving rule clobber that prefill (#478).
    if (matchedCheck) return;
    // Shared matchVendorRuleForTransaction helper — the SAME matcher bulk coding
    // uses (#480) — reads the real vendor_rule schema: match_pattern / match_type /
    // category_id / facility_id / active.
    const match = matchVendorRuleForTransaction(vendorRules, transaction);
    if (!match) return;

    // Shared with the bulk path so single and bulk coding apply rules identically.
    const { vendor, staffId, resolved, staffPending } = resolveRuleVendorLink(
      match.vendor_id,
      vendors,
      staff,
    );

    // The id can be applied before the vendor list settles: VendorCombobox
    // resolves its trigger label from the full (unfiltered) list, so the field
    // reads correctly on its own once the fetch lands — which also means a
    // contractor kept off the idle browse list still displays by name.
    if (match.vendor_id) {
      setPayeeVendorId(match.vendor_id);
      if (vendor) setVendorName(vendorLabel(vendor));
    }

    if (!ruleApplied.current) {
      ruleApplied.current = true;
      setAllocations([{
        facility_id: companyLevelRow ? "" : (match.facility_id || defaultFacilityId),
        expense_category_id: match.category_id,
        resident_id: null,
        staff_id: staffId,
        amount: txAmount,
        notes: "",
      }]);
    } else if (staffId) {
      // Refining pass — only the untouched single suggested row, and only when
      // no worker/resident has been chosen in the meantime.
      setAllocations(prev =>
        prev.length === 1 && !prev[0].staff_id && !prev[0].resident_id
          ? [{ ...prev[0], staff_id: staffId }]
          : prev
      );
    }

    if (!match.vendor_id || (resolved && !staffPending)) ruleComplete.current = true;
  }, [vendorRules.length, vendors.length, staff.length, defaultFacilityId]);

  // ── Check-register auto-match ──────────────────────────────────────────────
  // When the row is a bank CHECK debit, surface the outstanding written check it
  // most likely clears (same LLC + exact amount + check_date 0–45d before the
  // bank date) and pre-fill the coding form from it. NEVER auto-saves — the coder
  // reviews the banner and clicks Save. On save the matched check is marked
  // cleared transactionally (see saveMutation).
  const registerLlcId = llcId || transaction.llc_id || null;
  const isCheckTxn = /check/i.test(transaction.description || "");

  const { data: registerCandidates = [] } = useQuery({
    queryKey: ["register-check-candidates", transaction.id, registerLlcId],
    queryFn: () => findRegisterMatchesForTransaction({ ...transaction, llc_id: registerLlcId }),
    enabled: isCheckTxn && !!registerLlcId,
  });

  const [matchedCheck, setMatchedCheck] = useState(null);
  const [matchDismissed, setMatchDismissed] = useState(false);

  // Pre-fill vendor + category + facility + allocation split from a chosen check.
  const applyCheck = (check) => {
    setMatchedCheck(check);
    if (check.vendor_id) {
      setPayeeVendorId(check.vendor_id);
      const v = vendorById[check.vendor_id];
      if (v) setVendorName(vendorLabel(v));
    }
    setAllocations(allocationsFromCheck(check, defaultFacilityId, txAmount).map(a => (companyLevelRow ? { ...a, facility_id: "" } : a)));
  };

  // Exactly one candidate → auto-prefill (still requires the coder to Save).
  // Multiple → the picker below lets them choose. Dismissal is sticky so a
  // rescan doesn't re-apply a match the coder rejected.
  useEffect(() => {
    if (!isCheckTxn || matchDismissed || matchedCheck) return;
    if (registerCandidates.length === 1) applyCheck(registerCandidates[0]);
  }, [registerCandidates, matchDismissed]);

  // Back-fill the matched vendor's display name once the vendor list resolves
  // (applyCheck may have run before vendors loaded). payee_vendor_id already
  // drives the combobox label; this keeps the saved vendor_name in sync.
  useEffect(() => {
    if (matchedCheck?.vendor_id && !vendorName) {
      const v = vendorById[matchedCheck.vendor_id];
      if (v) setVendorName(vendorLabel(v));
    }
  }, [vendorById, matchedCheck]);

  const matchedPayeeName = matchedCheck ? vendorById[matchedCheck.vendor_id]?.display_name || "" : "";

  // ── Shared payee-matching engine suggestion (task: Expense Coding
  // suggestion-on-open) ───────────────────────────────────────────────────
  // Calls the SAME check#/ACH-tail engine the Payee Matching screen's "Run
  // Scan" uses (get_payee_match_suggestion -> find_payee_matches, see
  // supabase/migrations/20260911073933_shared_payee_matching_engine.sql) —
  // not a second, reimplemented matcher. Deliberately lower priority than
  // the check-register banner above (checkClearingMatch's amount+date-window
  // match is more specific than the engine's exact check_number join, and is
  // already what the coder sees/expects for written checks) — only shown
  // when no check banner is up and no vendor is selected yet.
  const engineSuggestionEnabled = !payeeVendorId && !matchedCheck && !isCheckTxn && !!transaction.id;
  const { data: engineSuggestion } = useQuery({
    queryKey: ["payee-match-suggestion", transaction.id],
    queryFn: async () => {
      const res = await base44.functions.invoke("getPayeeMatchSuggestion", { transaction_id: transaction.id });
      return res?.data || null;
    },
    enabled: engineSuggestionEnabled,
    staleTime: 60_000,
  });
  const [engineSuggestionDismissed, setEngineSuggestionDismissed] = useState(false);
  const engineTopVendorId = engineSuggestion?.top_vendor_id || null;
  const engineTopVendorName = engineTopVendorId ? vendorById[engineTopVendorId]?.display_name : null;
  const showEngineSuggestion =
    engineSuggestionEnabled &&
    !engineSuggestionDismissed &&
    engineTopVendorId &&
    (engineSuggestion.state === "confident" || engineSuggestion.state === "needs_review");

  const acceptEngineSuggestion = () => {
    if (!engineTopVendorId) return;
    setPayeeVendorId(engineTopVendorId);
    if (engineTopVendorName) setVendorName(engineTopVendorName);
    setAllocations(prev =>
      prev.length === 1
        ? [{
            ...prev[0],
            facility_id: companyLevelRow ? "" : (engineSuggestion.suggested_facility_id || prev[0].facility_id),
            expense_category_id: engineSuggestion.suggested_category_id || prev[0].expense_category_id,
          }]
        : prev
    );
    setEngineSuggestionDismissed(true);
  };

  // ── Lyft/Uber ride advances ────────────────────────────────────────────────
  // A ride on a company card is usually NOT the home's transportation cost: the
  // worker agreed to repay it, which makes it a repayable advance (150) against
  // that worker. The matching payroll deduction is what proves it, so this
  // offers the deduction and, on Save, records the link so the same deduction
  // can never be collected against a second identically-priced ride.
  //
  // Enabled only for ride rows, so no other coding pays for these two reads.
  const isRideCharge = isRideChargeTransaction(transaction);

  const { data: rideDeductions = [], isFetched: rideDeductionsFetched } = useQuery({
    queryKey: ["ride-advance-deductions"],
    queryFn: fetchRideDeductions,
    enabled: isRideCharge,
    staleTime: 60_000,
  });
  // The pool exists ONLY to answer "would this deduction also fit another ride
  // charge?" — the reverse half of the uniqueness test. Without it a lone
  // candidate would be pre-filled even when it is contested.
  // Keyed on the AMOUNTS, not the row count: two different deductions can share
  // a count, and the pool is a function of the amounts alone.
  const rideAmountKey = useMemo(
    () => [...new Set(rideDeductions.map((d) => Math.abs(Number(d.amount) || 0)))].sort().join(","),
    [rideDeductions]
  );
  const { data: rideChargePool = [], isFetched: ridePoolFetched } = useQuery({
    queryKey: ["ride-advance-charge-pool", rideAmountKey],
    queryFn: () => fetchRideChargePool(rideDeductions),
    enabled: isRideCharge && rideDeductions.length > 0,
    staleTime: 60_000,
  });

  // Both reads must have landed before a suggestion may be shown. Until the
  // charge pool is in, `alsoFits` is empty for every candidate — so a CONTESTED
  // deduction (one that also fits another ride charge) would render for a moment
  // as a clean single match with a "Use this" button. Confirming inside that
  // window would award a contested deduction without the accountant ever being
  // told it was contested, which is the one mistake this panel exists to prevent.
  const rideSuggestionReady =
    isRideCharge && rideDeductionsFetched && (rideDeductions.length === 0 || ridePoolFetched);

  // Company names for the panel, which prints the card's company and the
  // payroll's company side by side. Same ["llcs"] key the page uses, so React
  // Query serves the cached rows and this costs no extra request.
  const { data: rideLlcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
    enabled: isRideCharge,
  });
  const llcByCode = useMemo(
    () => Object.fromEntries((rideLlcs || []).map((l) => [l.llc_id, l])),
    [rideLlcs]
  );

  const [rideDismissed, setRideDismissed] = useState(false);
  // The deduction the accountant confirmed, held until Save succeeds. Never a
  // write on its own — see the saveMutation tail.
  const [rideLinkDeduction, setRideLinkDeduction] = useState(null);

  const rideSuggestion = useMemo(
    () =>
      rideSuggestionReady
        ? buildRideSuggestion({
            charge: transaction,
            deductions: rideDeductions,
            charges: rideChargePool,
          })
        : null,
    [rideSuggestionReady, transaction, rideDeductions, rideChargePool]
  );

  // Code as a worker advance against a named worker, and remember the link.
  const acceptRideAdvance = (deduction) => {
    const advanceId = categoryIdByCode(categories, WORKER_ADVANCE_CODE);
    if (!advanceId) {
      toast({
        title: "Category not found",
        description: `No active expense category with code ${WORKER_ADVANCE_CODE} (${WORKER_ADVANCE_NAME}).`,
        variant: "destructive",
      });
      return;
    }
    setRideLinkDeduction(deduction);
    setAllocations(prev =>
      prev.length === 1
        ? [advanceAllocation(prev[0], { categoryId: advanceId, staffId: deduction.staff_id })]
        : prev
    );
  };

  // "Advance to a worker" with no deduction on file: category only. The worker
  // is picked in the allocation row's existing Staff / Contractor field rather
  // than in a second picker here, so there is one place a worker is chosen.
  const chooseRideAdvanceNoDeduction = () => {
    const advanceId = categoryIdByCode(categories, WORKER_ADVANCE_CODE);
    if (!advanceId) return;
    setRideLinkDeduction(null);
    setAllocations(prev =>
      prev.length === 1 ? [advanceAllocationNoWorker(prev[0], { categoryId: advanceId })] : prev
    );
    setRideDismissed(true);
    toast({
      title: "Coded as a worker advance",
      description: "Name the worker in the Staff / Contractor field before saving.",
    });
  };

  // "Company pays": Transportation, with a note recording that the absence of a
  // deduction is a fact about today rather than a decision that it is a cost.
  const chooseRideCompanyPays = () => {
    const transportId = categoryIdByCode(categories, TRANSPORTATION_CODE);
    if (!transportId) return;
    setRideLinkDeduction(null);
    setAllocations(prev =>
      prev.length === 1 ? [transportationAllocation(prev[0], { categoryId: transportId })] : prev
    );
    setRideDismissed(true);
  };

  // A confirmed link is only meaningful while the allocation still names that
  // worker and still carries the advance category. If the accountant changes
  // either afterwards, the link is dropped rather than saved against coding it
  // no longer describes.
  const rideLinkStillValid = rideLinkIsStillValid({
    deduction: rideLinkDeduction,
    allocations,
    categories,
  });

  const uploadReceiptMutation = useMutation({
    mutationFn: async (file) => {
      const ext = (file.name || "file").split(".").pop();
      const path = `receipts/${transaction.id}/${Date.now()}-0.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, file, { upsert: false });
      if (error) throw new Error(error.message);
      return supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
    },
    onSuccess: (url) => {
      setReceiptUrl(url);
      setUploadingReceipt(false);
      toast({ title: "Receipt uploaded successfully" });
    },
    onError: err => {
      setUploadingReceipt(false);
      toast({ title: "Upload failed", description: err.message, variant: "destructive" });
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Validate transaction can be edited
      if (transaction.reconciled) {
        throw new Error("Reconciled transactions cannot be modified");
      }

      // Validate no allocation has both resident and staff
      const hasConflict = allocations.some(a => a.resident_id && a.staff_id);
      if (hasConflict) {
        throw new Error("Cannot allocate to both resident and staff in the same row");
      }

      // Gift-card / cash (1099-reportable) rows must name the worker.
      if (allocationsHaveGiftCardWorkerGap(categories, allocations)) {
        throw new Error("Gift card/cash (1099) allocations require a worker. Select the staff member each gift-card row was for.");
      }

      // Sync vendor + receipt up front. Status flip is reserved for
      // validateAndCodeTransaction so the cross-LLC + sum guards are the sole
      // authority on whether a transaction becomes 'coded'.
      await base44.entities.BankTransaction.update(transaction.id, {
        vendor_name: vendorName,
        payee_vendor_id: payeeVendorId || null,
        receipt_url: receiptUrl || null,
      });

      // Idempotent retry: wipe any allocations from a prior failed save before
      // re-creating, so an LLC-mismatch rejection followed by a fix doesn't
      // leave duplicates.
      const priorAllocations = await base44.entities.TransactionAllocation.filter({
        bank_transaction_id: transaction.id,
      });
      if (priorAllocations.length > 0) {
        await Promise.all(
          priorAllocations.map(a => base44.entities.TransactionAllocation.delete(a.id))
        );
      }
      for (const alloc of allocations) {
        await base44.entities.TransactionAllocation.create({
          ...alloc,
          // Coerce any unselected/"None" optional UUID to NULL, never "".
          facility_id: toUuidOrNull(alloc.facility_id),
          expense_category_id: toUuidOrNull(alloc.expense_category_id),
          resident_id: toUuidOrNull(alloc.resident_id),
          staff_id: toUuidOrNull(alloc.staff_id),
          bank_transaction_id: transaction.id,
        });
      }

      // Server-side validation. validateAndCodeTransaction enforces:
      //   - sum(allocations) == BankTransaction.amount
      //   - every allocation.facility_id ∈ same LLC as the parent BankAccount
      // On success it flips status='coded' with audit fields. On failure it
      // returns 422 with structured details that surface as the toast below.
      const res = await base44.functions.invoke("validateAndCodeTransaction", {
        bank_transaction_id: transaction.id,
      });
      const data = res?.data ?? res;
      if (!data?.success) {
        const details = data?.details
          || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
              ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
              : "");
        throw new Error([data?.error || "Could not code transaction", details].filter(Boolean).join(" — "));
      }

      // Apply the PNI decisions collected before this mutation ran (see
      // handleSaveClick/handlePniResolve). Runs AFTER the transaction is
      // successfully coded, since these decisions are advisory metadata on
      // pni_transaction — never a condition of coding succeeding — and a
      // failure here must not be confused with a coding failure.
      //
      //   link   — set that pni_transaction row's bank_transaction_id. Nothing
      //            else on the row changes.
      //   create — explicit opt-in only: insert a brand-new pni_transaction
      //            row already linked to this bank transaction. llc_id is
      //            always derived from the RESIDENT (requireResidentLlcId),
      //            never from the bank transaction's LLC — same rule
      //            PniTransactionDialog uses.
      //   skip   — the accountant cancelled the check for this row; nothing
      //            written.
      const pniWarnings = [];
      for (const alloc of allocations) {
        if (!allocationIsPniEligible(categories, alloc)) continue;
        const decision = pniDecisions[pniRowSignature(alloc)];
        if (!decision || decision.type === "skip") continue;
        try {
          if (decision.type === "link") {
            await base44.entities.PniTransaction.update(decision.pniTransactionId, {
              bank_transaction_id: transaction.id,
            });
          } else if (decision.type === "create") {
            const llcId = await requireResidentLlcId(alloc.resident_id);
            await base44.entities.PniTransaction.create({
              resident_id: alloc.resident_id,
              llc_id: llcId,
              txn_type: "purchase",
              amount: Math.abs(alloc.amount || 0),
              transaction_date: transaction.transaction_date,
              description: alloc.notes || vendorName || transaction.description || undefined,
              bank_transaction_id: transaction.id,
            });
          }
        } catch (err) {
          // Non-fatal: the coding itself already succeeded. Surface as a
          // warning so the operator can retry the PNI link/create by hand
          // from the resident's PNI tab or the Unlinked PNI Purchases view.
          pniWarnings.push(`PNI ${decision.type === "link" ? "link" : "purchase"} for ${vendorName || "this line"}: ${err.message}`);
        }
      }

      // Ride-advance link. Same ordering rule as the PNI links above: the
      // coding is the money-affecting, server-validated step and has already
      // succeeded, so a failure to record the link is surfaced as a warning
      // rather than thrown. The partial unique index on
      // staff_payroll_adjustment.ride_bank_transaction_id is what actually
      // prevents the same deduction being claimed twice — this write just asks
      // for it, and reports a refusal in words.
      let rideWarning = null;
      if (rideLinkStillValid) {
        const linkRes = await linkRideAdvance(rideLinkDeduction.id, transaction.id);
        if (!linkRes.ok) rideWarning = linkRes.error;
      }

      // Register match, bundled with the coding save. Ordering is deliberate:
      // code FIRST (the money-affecting, server-validated step), then mark the
      // written check cleared. A clear failure here therefore never strands a
      // 'cleared' check against an uncoded transaction — the coding stands and
      // the check simply remains outstanding for the Check Register's Suggested
      // clears to pick up. stampCheckNumber links the (now coded) bank row so
      // that number-based rescan self-heals the pairing. Non-fatal: surfaced as
      // a warning, not thrown, so a successful coding still completes.
      let checkWarning = null;
      if (matchedCheck) {
        const clearRes = await clearCheck(matchedCheck.id, transaction.id, {
          matchedBy: "expense_coding",
          stampCheckNumber: matchedCheck.check_number,
        }).catch((err) => ({ ok: false, error: err?.message }));
        if (!clearRes.ok) {
          checkWarning = clearRes.error === "already_cleared"
            ? `Check #${matchedCheck.check_number} was already cleared elsewhere — no change made to it.`
            : `Transaction coded, but check #${matchedCheck.check_number} couldn't be marked cleared (${clearRes.error || "unknown error"}). Clear it from the Check Register.`;
        }
      }
      return { checkWarning, pniWarnings, rideWarning };
    },
    onSuccess: (result) => {
      // Single hierarchical-prefix invalidation cascades to every
      // BankTransaction view (all, uncoded, coding-queue, coded, ops,
      // missing-receipts, reconciliation, import-existing).
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      // A cleared register check changes these views.
      qc.invalidateQueries({ queryKey: ["check-register-all"] });
      qc.invalidateQueries({ queryKey: ["check-clearing-matches"] });
      qc.invalidateQueries({ queryKey: ["null-check-candidates"] });
      qc.invalidateQueries({ queryKey: ["register-check-candidates"] });
      // A newly linked deduction must stop being offered on every other ride row.
      qc.invalidateQueries({ queryKey: ["ride-advance-deductions"] });
      qc.invalidateQueries({ queryKey: ["ride-advance-charge-pool"] });
      toast({ title: "Transaction coded successfully" });
      if (result?.checkWarning) {
        toast({ title: "Check not cleared", description: result.checkWarning, variant: "destructive" });
      }
      if (result?.pniWarnings?.length > 0) {
        toast({ title: "PNI purchase not saved", description: result.pniWarnings.join(" "), variant: "destructive" });
      }
      if (result?.rideWarning) {
        toast({ title: "Ride advance link not recorded", description: result.rideWarning, variant: "destructive" });
      }
      setPniDecisions({});

      // Offer to remember this payee — but only when it isn't already
      // remembered. This check used to read `r.vendor_name`, a column
      // vendor_rule does not have, so it was ALWAYS undefined: the popup fired
      // on every save even for payees that already had a rule. Compare on
      // match_pattern using the same key as uq_vendor_rule_pattern.
      const rulePattern = normalizeRulePattern(vendorName);
      const existingRule = findRuleForPattern(vendorRules, rulePattern);

      if (!existingRule && rulePattern && allocations[0]?.expense_category_id) {
        setRuleVendor(rulePattern);
        setRuleVendorId(payeeVendorId || null);
        setRuleCategoryId(allocations[0].expense_category_id);
        setShowRuleDialog(true);
      } else {
        onSaved();
      }
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Census-split save path — bypasses the manual allocations array entirely.
  // Vendor + receipt are still synced first (same as manual save), then the
  // split_transaction_by_census RPC writes one allocation row per home and
  // flips the transaction to 'coded' server-side.
  const censusSaveMutation = useMutation({
    mutationFn: async () => {
      if (transaction.reconciled) {
        throw new Error("Reconciled transactions cannot be modified");
      }
      await base44.entities.BankTransaction.update(transaction.id, {
        vendor_name: vendorName,
        payee_vendor_id: payeeVendorId || null,
        receipt_url: receiptUrl || null,
      });
      return splitTransactionByCensus({
        bankTransactionId: transaction.id,
        expenseCategoryId: censusCategoryId,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      toast({ title: "Transaction split by census and coded" });
      onSaved();
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Code Transaction</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="p-3 bg-muted/30 rounded-md text-sm">
            <p className="font-medium">{transaction.description}</p>
            <p className="text-muted-foreground text-xs mt-1">
              {transaction.transaction_date ? format(parseISO(transaction.transaction_date), "MMM d, yyyy") : ""} · {fmt(transaction.amount)}
            </p>
          </div>

          {/* Matched-check banner — pre-filled from the register, editable before save. */}
          {matchedCheck && (
            <div className="flex items-start gap-2 p-3 rounded-md bg-blue-50 text-blue-800 border border-blue-200 text-sm">
              <Link2 className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="font-medium">
                  Matched to Check #{matchedCheck.check_number}
                  {matchedPayeeName ? ` (${matchedPayeeName})` : ""} from the register — review and save.
                </p>
                <p className="text-xs text-blue-700 mt-0.5">
                  Saving codes this transaction and marks the check cleared. Edit anything below before saving.
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-blue-700 hover:text-blue-900 shrink-0"
                onClick={() => { setMatchedCheck(null); setMatchDismissed(true); }}
              >
                Not a match
              </Button>
            </div>
          )}

          {/* Shared engine suggestion (ACH tail / no-check-number path) — same
              engine as Payee Matching's "Run Scan". One click to accept. */}
          {showEngineSuggestion && (
            <div className="flex items-start gap-2 p-3 rounded-md bg-violet-50 text-violet-800 border border-violet-200 text-sm">
              <Wand2 className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="font-medium">
                  Suggested payee: {engineTopVendorName || engineTopVendorId}
                  {engineSuggestion.state === "needs_review" ? " (ambiguous — top match shown)" : ""}
                </p>
                <p className="text-xs text-violet-700 mt-0.5">
                  Via {engineSuggestion.mechanism === "ach_tail" ? "ACH tail" : engineSuggestion.mechanism}
                  {engineSuggestion.extracted_tail ? ` ••${engineSuggestion.extracted_tail}` : ""} — accepting also
                  fills category/facility from this vendor's defaults where known.
                </p>
              </div>
              <Button size="sm" className="h-7 text-xs shrink-0" onClick={acceptEngineSuggestion}>
                Accept
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-violet-700 hover:text-violet-900 shrink-0"
                onClick={() => setEngineSuggestionDismissed(true)}
              >
                Dismiss
              </Button>
            </div>
          )}

          {/* Lyft/Uber ride advance — is this a repayable advance to a worker
              (a matching payroll deduction exists) or a transportation cost
              the company bore? Pre-fills at most; never saves. */}
          {isRideCharge && !rideDismissed && rideSuggestionReady && (
            <RideAdvanceSuggestion
              suggestion={rideSuggestion}
              charge={transaction}
              staffList={staff}
              llcByCode={llcByCode}
              onAcceptAdvance={acceptRideAdvance}
              onChooseAdvanceNoDeduction={chooseRideAdvanceNoDeduction}
              onChooseCompanyPays={chooseRideCompanyPays}
              onDismiss={() => setRideDismissed(true)}
            />
          )}

          {/* Multiple candidates — pick one to pre-fill (no auto-select). */}
          {isCheckTxn && !matchedCheck && !matchDismissed && registerCandidates.length > 1 && (
            <div className="p-3 rounded-md bg-blue-50 border border-blue-200 text-sm space-y-2">
              <p className="font-medium text-blue-800 flex items-center gap-1.5">
                <Link2 className="w-4 h-4 shrink-0" />
                {registerCandidates.length} outstanding checks match this amount — pick one to pre-fill:
              </p>
              <div className="space-y-1">
                {registerCandidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => applyCheck(c)}
                    className="w-full text-left px-3 py-2 rounded-md border border-blue-200 bg-background hover:bg-blue-100 text-xs flex items-center justify-between gap-2"
                  >
                    <span className="truncate">
                      #{c.check_number} · {vendorById[c.vendor_id]?.display_name || "—"} ·{" "}
                      {c.check_date ? format(parseISO(c.check_date), "MMM d, yyyy") : "—"}
                    </span>
                    <span className="font-semibold shrink-0">{fmt(c.amount)}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setMatchDismissed(true)}
                  className="text-xs text-blue-700 underline hover:text-blue-900"
                >
                  None of these — code manually
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs mb-1 block">Vendor</Label>
              <VendorCombobox
                vendorId={payeeVendorId}
                vendorName={vendorName}
                onSelect={({ payee_vendor_id, vendor_name }) => {
                  setPayeeVendorId(payee_vendor_id);
                  setVendorName(vendor_name);
                }}
                hideContractors
                buttonClassName="h-8"
                placeholder="Search or add a vendor…"
              />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Receipt</Label>
              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.gif"
                  className="hidden"
                  onChange={e => {
                    if (e.target.files?.[0]) {
                      setUploadingReceipt(true);
                      uploadReceiptMutation.mutate(e.target.files[0]);
                    }
                  }}
                />
                {receiptUrl ? (
                  <div className="flex items-center gap-2 flex-1">
                    <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs gap-1 flex-1 justify-start">
                      <FileText className="w-3 h-3" />
                      <ReceiptLink url={receiptUrl} className="underline truncate" fallback={<span className="truncate">Receipt on file</span>}>
                        View Receipt
                      </ReceiptLink>
                    </Badge>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 text-destructive"
                      onClick={() => setReceiptUrl("")}
                    >
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1 flex-1"
                    onClick={() => fileRef.current?.click()}
                    disabled={uploadingReceipt}
                  >
                    {uploadingReceipt ? (
                      <>
                        <div className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                        Uploading...
                      </>
                    ) : (
                      <>
                        <Upload className="w-3.5 h-3.5" />
                        Upload Receipt
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {llcHasMultipleFacilities && (
            <div className="flex items-center gap-2 p-2.5 rounded-md border border-border bg-muted/20">
              <Switch id="census-split-mode" checked={censusSplitMode} onCheckedChange={setCensusSplitMode} />
              <Label htmlFor="census-split-mode" className="text-xs cursor-pointer font-medium">
                Split across homes by census
              </Label>
              <span className="text-[11px] text-muted-foreground">
                — for expenses that can't be tied to one home (Walmart, consulting fees, supplies…)
              </span>
            </div>
          )}

          {censusSplitMode ? (
            <div className="space-y-3">
              <div>
                <Label className="text-xs mb-2 block font-semibold">Category</Label>
                <CategoryPicker
                  value={censusCategoryId}
                  onChange={setCensusCategoryId}
                  categories={categories}
                  buttonClassName="h-9 text-sm"
                />
              </div>
              <Label className="text-xs font-semibold block">Preview — split by resident census</Label>
              <CensusSplitPreview
                llcId={llcId}
                month={transaction.transaction_date}
                totalAmount={txAmount}
                categoryId={censusCategoryId}
              />
            </div>
          ) : (
            <>
              <div>
               <div className="flex items-center justify-between mb-2">
                 <Label className="text-xs font-semibold">Allocations</Label>
                 <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() =>
                   setAllocations(a => [...a, { facility_id: defaultFacilityId, expense_category_id: "", resident_id: null, staff_id: null, amount: remaining > 0 ? remaining : 0, notes: "" }])
                 }>
                   <Plus className="w-3 h-3" />Add Row
                 </Button>
               </div>
               <div className="space-y-2 mb-3">
                 {allocations.map((a, i) => (
                   <AllocationRow
                     key={i}
                     alloc={a}
                     categories={categories}
                     facilities={facilityOptions}
                     companyLevelLabel={companyLevelLabel}
                     hideFacility={companyLevelRow && !companyFlagged}
                     residents={residents}
                     staff={staff}
                     onChange={updated => setAllocations(prev => prev.map((x, j) => j === i ? updated : x))}
                     onRemove={() => setAllocations(prev => prev.filter((_, j) => j !== i))}
                   />
                 ))}
               </div>
                <div className="text-xs font-semibold text-muted-foreground">
                  Remaining: <span className={remaining > 0.01 ? "text-amber-600" : "text-emerald-600"}>{fmt(remaining)}</span>
                </div>
              </div>

              <div className={`flex items-center justify-between p-3 rounded-md text-sm font-medium ${balanced ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                {balanced ? (
                  <span className="flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />Balanced — ready to save</span>
                ) : (
                  <span className="flex items-center gap-1"><AlertTriangle className="w-4 h-4" />Remaining: {fmt(remaining)}</span>
                )}
                <span>Total: {fmt(txAmount)}</span>
              </div>

              {giftCardWorkerGap && (
                <div className="flex items-center gap-2 p-3 rounded-md bg-red-50 text-red-700 text-sm">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  A gift-card/cash (1099) allocation needs the worker it was for. Select a staff member on each flagged row.
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {censusSplitMode ? (
            <Button disabled={!censusSplitReady || censusSaveMutation.isPending} onClick={() => censusSaveMutation.mutate()}>
              {censusSaveMutation.isPending ? "Splitting..." : "Save Census Split & Mark Coded"}
            </Button>
          ) : (
            <Button disabled={!balanced || giftCardWorkerGap || saveMutation.isPending || pendingSaveAfterPni} onClick={handleSaveClick}>
              {saveMutation.isPending ? "Saving..." : "Save & Mark Coded"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>

      <CreateRuleDialog
        vendorName={ruleVendor}
        vendorId={ruleVendorId}
        categoryId={ruleCategoryId}
        categories={categories}
        isOpen={showRuleDialog}
        onClose={() => {
          setShowRuleDialog(false);
          onSaved();
        }}
        onCreated={() => {
          qc.invalidateQueries({ queryKey: ["vendor-rules"] });
          setShowRuleDialog(false);
          onSaved();
        }}
      />

      {pniDialogIndex !== null && (() => {
        const r = residents.find(res => res.id === allocations[pniDialogIndex]?.resident_id);
        const residentName = r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || r.full_name : "";
        return (
          <PniMatchDialog
            open={pniDialogIndex !== null}
            residentName={residentName}
            amount={allocations[pniDialogIndex]?.amount}
            candidates={pniDialogCandidates}
            onResolve={handlePniResolve}
            onOpenChange={(v) => { if (!v) handlePniResolve({ type: "cancel" }); }}
          />
        );
      })()}
    </Dialog>
  );
}

// Summary of a bulk-coding run: how many were coded, and every skip with the
// exact reason (no facility / no rule match / 1099 / validation error) so the
// user can see WHY each transaction was left uncoded — never a silent miss.
function BulkResultDialog({ result, onClose }) {
  if (!result) return null;
  const { coded, skipped } = result;
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bulk coding complete</DialogTitle>
          <DialogDescription>
            {coded.length} coded successfully · {skipped.length} skipped
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center gap-2 p-3 rounded-md bg-emerald-50 text-emerald-700 text-sm">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {coded.length} transaction{coded.length === 1 ? "" : "s"} coded and dropped from the queue.
          </div>
          {skipped.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-700">
                <AlertTriangle className="w-4 h-4" />
                {skipped.length} skipped — still uncoded:
              </div>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {skipped.map(({ tx, reason }) => (
                  <div key={tx.id} className="text-xs p-2 rounded-md bg-muted/40 border border-border">
                    <div className="font-medium truncate" title={tx.description || ""}>
                      {tx.description || "(no description)"} · {fmt(tx.amount)}
                    </div>
                    <div className="text-amber-700 mt-0.5">{reason}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Bulk action bar shown when ≥1 uncoded row is selected. Applies a single
// category per transaction (splits are out of scope) through the SAME
// TransactionAllocation.create + validateAndCodeTransaction path used by single
// coding — never bypassing validation. Facility for each transaction is
// resolved from its own LLC via the single-facility auto-select rule.
function BulkCodeBar({ selectedTransactions, categories, facilities, vendorRules, staff, llcKeyForRow, companyLevelInfo, onDone }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [categoryId, setCategoryId] = useState("");
  const [payeeVendorId, setPayeeVendorId] = useState(null);
  const [vendorName, setVendorName] = useState("");
  const [useRuleSuggested, setUseRuleSuggested] = useState(false);
  const [useCensusSplit, setUseCensusSplit] = useState(false);
  // "Assign a home" — third mutually-exclusive bulk mode. Every selected
  // transaction is coded to the SAME category (the shared `categoryId`
  // picker above) but its OWN chosen facility, via the identical
  // TransactionAllocation.create + validateAndCodeTransaction path the other
  // two modes (and single-transaction coding) use — see codeOne() below.
  const [useAssignHome, setUseAssignHome] = useState(false);
  // "Apply this home to all selected" — only meaningful when every selected
  // transaction shares one LLC (see llcSummary below). Rows the coder has not
  // manually overridden track this value; changing it re-syncs them.
  const [allHomeFacilityId, setAllHomeFacilityId] = useState("");
  // Per-row manual overrides: txId -> facility_id. Presence of a key means the
  // coder explicitly picked that row's home — it is never re-synced by the
  // "all" picker, and it is what "N overridden" counts.
  const [rowFacilityOverrides, setRowFacilityOverrides] = useState({});
  const [progress, setProgress] = useState(null); // { done, total }
  const [result, setResult] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const count = selectedTransactions.length;
  const canApply = count > 0 && !useAssignHome && (useRuleSuggested || !!categoryId) && !progress;
  // Census split needs its own fixed category (rule-suggested category picks
  // per-row and is out of scope for a census sweep) and is mutually
  // exclusive with rule-suggested mode.
  const canApplyCensus = count > 0 && !!categoryId && !useRuleSuggested && !useAssignHome && !progress;

  // ── "Assign a home" support ────────────────────────────────────────────
  // LLC-scoped facility options for one row, via the SAME helper the
  // single-coding modal and rule-suggested bulk path use (facilityOptionsForTransaction,
  // src/lib/codingSort.js — CLAUDE.md §3 rule 3: Facility.llc_id is the scope key).
  // Company-level rows (flagged company, or zero homes) are coded with a blank
  // home — never a census split, never a rule's home.
  const isCompanyLevelRow = (t) => !!companyLevelInfo?.isCompanyLevel(llcKeyForRow(t));
  const isFlaggedRow = (t) => !!companyLevelInfo?.isFlagged(llcKeyForRow(t));

  const facilityOptionsForRow = (t) =>
    facilityOptionsForTransaction(facilities, { ...t, llc_id: llcKeyForRow(t) });

  // Every distinct LLC among the current selection. More than one means the
  // "apply to all" picker cannot mean anything (its facility list would mix
  // companies), so it is disabled and every row must be picked individually.
  const selectedLlcKeys = useMemo(
    () => Array.from(new Set(selectedTransactions.map((t) => llcKeyForRow(t) || null))),
    [selectedTransactions, llcKeyForRow]
  );
  const singleLlcKey = selectedLlcKeys.length === 1 ? selectedLlcKeys[0] : null;
  const isMultiLlc = selectedLlcKeys.length > 1;

  // Facility list for the "apply to all" picker — only meaningful/shown when
  // the whole selection shares one LLC AND that LLC has more than one
  // facility (a single-facility LLC keeps the existing auto-route behavior:
  // no picker, straight to that one home).
  const allPickerOptions = singleLlcKey
    ? facilityOptionsForTransaction(facilities, { llc_id: singleLlcKey })
    : { options: [], autoFacilityId: "" };
  const singleLlcIsCompanyLevel = !!singleLlcKey && !!companyLevelInfo?.isCompanyLevel(singleLlcKey);
  const showAllHomePicker = useAssignHome && !isMultiLlc && !singleLlcIsCompanyLevel && allPickerOptions.options.length > 1;

  // Resolved facility for one row: an explicit per-row override always wins;
  // otherwise a single-LLC selection follows the "all" picker (falling back to
  // that LLC's own auto single-facility id before the picker has a value),
  // and a multi-LLC selection falls back to ITS OWN row-scoped auto
  // single-facility id (spec #4 — a single-facility LLC never needs a pick,
  // even inside a multi-company selection).
  const effectiveFacilityIdForRow = (t) => {
    if (Object.prototype.hasOwnProperty.call(rowFacilityOverrides, t.id)) {
      return rowFacilityOverrides[t.id];
    }
    // Company-level row: the company itself unless a person picked a home.
    if (isCompanyLevelRow(t)) return COMPANY_LEVEL_VALUE;
    const { autoFacilityId } = facilityOptionsForRow(t);
    if (singleLlcKey) return allHomeFacilityId || allPickerOptions.autoFacilityId || autoFacilityId || "";
    return autoFacilityId || "";
  };

  const overriddenCount = useMemo(
    () => selectedTransactions.filter((t) => Object.prototype.hasOwnProperty.call(rowFacilityOverrides, t.id)).length,
    [selectedTransactions, rowFacilityOverrides]
  );

  const setRowOverride = (txId, facilityId) =>
    setRowFacilityOverrides((prev) => ({ ...prev, [txId]: facilityId }));

  // Every selected row must resolve to a real facility before Apply is
  // enabled — required unconditionally in the multi-LLC case (spec #3), and
  // just as true in the single-LLC case once the "all" picker itself is
  // required (a multi-facility LLC with no value chosen yet).
  const assignHomeAllResolved = selectedTransactions.every((t) => !!effectiveFacilityIdForRow(t));
  const canApplyAssignHome = count > 0 && !!categoryId && useAssignHome && assignHomeAllResolved && !progress;

  // Vendors, for the rule → vendor → staff hop in rule-suggested mode. Shares
  // VendorCombobox's cache key (the picker rendered in this very bar populates
  // it), so this is a cache read, not an extra round trip.
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors", "coding-combobox"],
    queryFn: async () => {
      const all = await listAll("Vendor", "display_name");
      return all; // every vendor, inactive included: same cache as VendorCombobox
    },
  });

  // Code ONE transaction through the shared single-coding path. Returns
  // { coded: true } or { reason } (a skip). Never throws — errors become skips.
  async function codeOne(t) {
    try {
      if (t.reconciled) return { reason: "reconciled — cannot modify" };

      // Census-split path — entirely separate from the single-facility flow
      // below. Vendor is still stamped (bar's hand-picked vendor, same as
      // fixed-category mode), then the whole allocation write + status flip
      // is delegated to split_transaction_by_census.
      if (useCensusSplit) {
        if (isCompanyLevelRow(t)) return { reason: "company-level company — never split by census" };
        if (!categoryId) return { reason: "no category" };
        if (isGiftCard1099CategoryId(categories, categoryId)) {
          return { reason: "1099 gift-card category — code individually to assign the worker" };
        }
        if (payeeVendorId || vendorName) {
          await base44.entities.BankTransaction.update(t.id, {
            payee_vendor_id: payeeVendorId || null,
            vendor_name: vendorName || t.vendor_name || null,
          });
        }
        try {
          await splitTransactionByCensus({ bankTransactionId: t.id, expenseCategoryId: categoryId });
          return { coded: true };
        } catch (err) {
          return { reason: err?.message || "census split failed" };
        }
      }

      // "Assign a home" — the bulk-chosen category, but each transaction's own
      // (possibly manually-picked) facility. Reuses the exact same write path
      // as every other mode below: one TransactionAllocation.create + the
      // server-side validateAndCodeTransaction RPC.
      if (useAssignHome) {
        if (!categoryId) return { reason: "no category" };
        if (isGiftCard1099CategoryId(categories, categoryId)) {
          return { reason: "1099 gift-card category — code individually to assign the worker" };
        }
        const picked = effectiveFacilityIdForRow(t);
        if (!picked) return { reason: "no home selected for this row" };
        // Company-level pick (or a company-level company's default) -> blank home.
        const facilityId = facilityIdFromPick(picked);
        if (!facilityId && !isCompanyLevelRow(t)) return { reason: "no home selected for this row" };

        if (payeeVendorId || vendorName) {
          await base44.entities.BankTransaction.update(t.id, {
            payee_vendor_id: payeeVendorId || null,
            vendor_name: vendorName || t.vendor_name || null,
          });
        }

        const priorAlloc = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: t.id });
        if (priorAlloc.length > 0) {
          await Promise.all(priorAlloc.map(a => base44.entities.TransactionAllocation.delete(a.id)));
        }

        await base44.entities.TransactionAllocation.create({
          bank_transaction_id: t.id,
          facility_id: toUuidOrNull(facilityId),
          expense_category_id: toUuidOrNull(categoryId),
          resident_id: null,
          staff_id: null,
          amount: Math.abs(t.amount || 0),
          notes: "",
        });

        const assignRes = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: t.id });
        const assignData = assignRes?.data ?? assignRes;
        if (!assignData?.success) {
          const details = assignData?.details
            || (Array.isArray(assignData?.mismatches) && assignData.mismatches.length > 0
                ? `${assignData.mismatches[0].facility_name || assignData.mismatches[0].facility_id} → ${assignData.mismatches[0].reason}`
                : "");
          return { reason: [assignData?.error || "validation failed", details].filter(Boolean).join(" — ") };
        }
        return { coded: true };
      }

      // Facility: resolve from the transaction's own LLC via the single-facility
      // auto-select rule (feed the effective LLC key so the bank-account
      // fallback applies). Multi-facility / unresolvable → manual.
      const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
      const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
      const companyLevelRow = isCompanyLevelRow(t);
      if (!autoFacilityId && !companyLevelRow) return { reason: "needs manual facility (LLC has multiple facilities)" };
      // Company level writes a blank home; never a rule's home.
      const rowFacilityId = companyLevelRow ? null : autoFacilityId;

      // Category: fixed, or each transaction's own rule-suggested category.
      //
      // In rule-suggested mode the row ALSO inherits its own rule's vendor and
      // contractor staff link. Stamping the bar's single hand-picked vendor onto
      // a batch where every row matched a different rule is simply wrong — the
      // rule already knows each row's payee. Outside rule-suggested mode nothing
      // changes: the shared hand-picked vendor still applies to every row.
      let cat = categoryId;
      let rowVendorId = payeeVendorId;
      let rowVendorName = vendorName;
      let rowStaffId = null;
      if (useRuleSuggested) {
        const rule = matchVendorRuleForTransaction(vendorRules, t);
        if (!rule || !rule.category_id) return { reason: "no rule match" };
        cat = rule.category_id;
        if (rule.vendor_id) {
          // Same helper the single-coding suggester uses — identical semantics,
          // including "active 1099 contractors only" for the staff hop.
          const { vendor, staffId } = resolveRuleVendorLink(rule.vendor_id, vendors, staff);
          rowVendorId = rule.vendor_id;
          rowVendorName = vendor ? vendorLabel(vendor) : (t.vendor_name || vendorName);
          rowStaffId = staffId;
        }
      }
      if (!cat) return { reason: "no category" };

      // Gift-card/cash 1099 categories need a worker (no worker picker in bulk)
      // — skip rather than mis-file the 1099 amount.
      if (isGiftCard1099CategoryId(categories, cat)) {
        return { reason: "1099 gift-card category — code individually to assign the worker" };
      }

      // Vendor applied to the transaction (same fields as single coding) — the
      // row's own rule vendor in rule-suggested mode, else the bar's pick.
      if (rowVendorId || rowVendorName) {
        await base44.entities.BankTransaction.update(t.id, {
          payee_vendor_id: rowVendorId || null,
          vendor_name: rowVendorName || t.vendor_name || null,
        });
      }

      // Idempotent: wipe any prior allocations before writing the single one.
      const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: t.id });
      if (prior.length > 0) {
        await Promise.all(prior.map(a => base44.entities.TransactionAllocation.delete(a.id)));
      }

      // ONE allocation = the transaction's full amount. staff_id is set only from
      // the rule's contractor hop (null for a fixed-category batch, and null for
      // non-contractor vendors) — no worker picker exists in bulk.
      await base44.entities.TransactionAllocation.create({
        bank_transaction_id: t.id,
        facility_id: toUuidOrNull(rowFacilityId),
        expense_category_id: toUuidOrNull(cat),
        resident_id: null,
        staff_id: toUuidOrNull(rowStaffId),
        amount: Math.abs(t.amount || 0),
        notes: "",
      });

      // SAME server-side validation + status flip as single coding.
      const res = await base44.functions.invoke("validateAndCodeTransaction", { bank_transaction_id: t.id });
      const data = res?.data ?? res;
      if (!data?.success) {
        const details = data?.details
          || (Array.isArray(data?.mismatches) && data.mismatches.length > 0
              ? `${data.mismatches[0].facility_name || data.mismatches[0].facility_id} → ${data.mismatches[0].reason}`
              : "");
        return { reason: [data?.error || "validation failed", details].filter(Boolean).join(" — ") };
      }
      return { coded: true };
    } catch (err) {
      return { reason: err?.message || "unexpected error" };
    }
  }

  const applyMutation = useMutation({
    mutationFn: async () => {
      const coded = [];
      const skipped = [];
      setProgress({ done: 0, total: count });
      // Sequential — each transaction does several writes + an RPC; serial keeps
      // ordering deterministic and avoids hammering the backend.
      for (let i = 0; i < selectedTransactions.length; i++) {
        const t = selectedTransactions[i];
        const outcome = await codeOne(t);
        if (outcome.coded) coded.push(t);
        else skipped.push({ tx: t, reason: outcome.reason });
        setProgress({ done: i + 1, total: count });
      }
      return { coded, skipped };
    },
    onSuccess: (res) => {
      setProgress(null);
      setResult(res);
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      toast({
        title: `Coded ${res.coded.length} of ${count}`,
        description: res.skipped.length ? `${res.skipped.length} skipped — see summary` : "All selected transactions coded",
      });
    },
    onError: (err) => {
      setProgress(null);
      toast({ title: "Bulk coding failed", description: err.message, variant: "destructive" });
    },
  });

  return (
    <>
      <div className="sticky top-0 z-20 mb-3 p-3 rounded-md border border-primary/30 bg-primary/5 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-primary">
            <Layers className="w-4 h-4" />
            {count} selected
          </div>

          <div className="min-w-52">
            <Label className="text-[11px] mb-1 block text-muted-foreground">
              Category {useRuleSuggested ? "(ignored — using rule)" : "(required)"}
            </Label>
            <CategoryPicker
              value={categoryId}
              onChange={setCategoryId}
              categories={categories}
              disabled={useRuleSuggested}
              buttonClassName="h-8 text-xs"
            />
          </div>

          <div className="min-w-52">
            <Label className="text-[11px] mb-1 block text-muted-foreground">Vendor (optional)</Label>
            <VendorCombobox
              vendorId={payeeVendorId}
              vendorName={vendorName}
              onSelect={({ payee_vendor_id, vendor_name }) => {
                setPayeeVendorId(payee_vendor_id);
                setVendorName(vendor_name);
              }}
              buttonClassName="h-8"
              placeholder="Search or add a vendor…"
            />
          </div>

          <div className="flex items-center gap-2 pb-1.5">
            <Switch
              id="use-rule"
              checked={useRuleSuggested}
              onCheckedChange={(v) => { setUseRuleSuggested(v); if (v) { setUseCensusSplit(false); setUseAssignHome(false); } }}
            />
            <Label htmlFor="use-rule" className="text-xs cursor-pointer">
              Use each transaction's rule-suggested category
            </Label>
          </div>

          <div className="flex items-center gap-2 pb-1.5">
            <Checkbox
              id="use-census-split"
              checked={useCensusSplit}
              disabled={useRuleSuggested}
              onCheckedChange={(v) => { setUseCensusSplit(!!v); if (v) { setUseRuleSuggested(false); setUseAssignHome(false); } }}
            />
            <Label htmlFor="use-census-split" className="text-xs cursor-pointer">
              Split across homes by census
            </Label>
          </div>

          <div className="flex items-center gap-2 pb-1.5">
            <Checkbox
              id="use-assign-home"
              checked={useAssignHome}
              disabled={useRuleSuggested}
              onCheckedChange={(v) => {
                setUseAssignHome(!!v);
                if (v) {
                  setUseRuleSuggested(false);
                  setUseCensusSplit(false);
                } else {
                  setAllHomeFacilityId("");
                  setRowFacilityOverrides({});
                }
              }}
            />
            <Label htmlFor="use-assign-home" className="text-xs cursor-pointer">
              Assign a home
            </Label>
          </div>

          <Button
            className="h-8 text-xs gap-1.5 ml-auto"
            disabled={!(useCensusSplit ? canApplyCensus : useAssignHome ? canApplyAssignHome : canApply) || applyMutation.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            {progress ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Coding {progress.done}/{progress.total}…
              </>
            ) : (
              <>
                <Code2 className="w-3.5 h-3.5" />
                Code Selected ({count})
              </>
            )}
          </Button>
        </div>
        {useRuleSuggested && (
          <p className="text-[11px] text-muted-foreground mt-2">
            Each transaction uses its own vendor-rule match. Transactions with no rule match are skipped.
          </p>
        )}
        {useCensusSplit && !useRuleSuggested && (
          <p className="text-[11px] text-muted-foreground mt-2">
            Each selected transaction is split across its company's homes in proportion to resident census
            that month — one allocation row per home. Transactions whose company has no census data are skipped.
          </p>
        )}

        {useAssignHome && (
          <div className="mt-3 space-y-2 p-3 rounded-md border border-border bg-background">
            {isMultiLlc ? (
              <p className="text-[11px] text-amber-700 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Selected transactions span multiple companies — pick a home for each row.
              </p>
            ) : showAllHomePicker ? (
              <div className="flex items-center gap-2 flex-wrap">
                <Label className="text-[11px] text-muted-foreground">Apply this home to all selected</Label>
                <Select value={allHomeFacilityId} onValueChange={setAllHomeFacilityId}>
                  <SelectTrigger className="h-8 text-xs w-56"><SelectValue placeholder="Select home" /></SelectTrigger>
                  <SelectContent>
                    {[...allPickerOptions.options].sort(byFacilityOrder).map(f => (
                      <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {overriddenCount > 0 && (
                  <Badge variant="outline" className="text-[11px] bg-amber-50 text-amber-700 border-amber-200">
                    {overriddenCount} overridden
                  </Badge>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                This company has only one home — every selected transaction is routed there automatically.
              </p>
            )}

            {/* Per-row picker — only for rows whose own LLC has more than one
                facility (a single-facility LLC auto-routes with no picker,
                per spec #4, even inside a multi-company selection). */}
            <div className="max-h-56 overflow-y-auto space-y-1 pt-1">
              {selectedTransactions.map(t => {
                const { options } = facilityOptionsForRow(t);
                // Zero-home company: no dropdown. Flagged company: dropdown stays,
                // company itself first, then its homes (resident money in/out).
                if (isCompanyLevelRow(t) && !isFlaggedRow(t)) return null;
                if (!isCompanyLevelRow(t) && options.length <= 1) return null;
                const isOverridden = Object.prototype.hasOwnProperty.call(rowFacilityOverrides, t.id);
                const value = effectiveFacilityIdForRow(t);
                return (
                  <div key={t.id} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate flex-1 text-muted-foreground" title={t.description || ""}>
                      {t.description || "(no description)"} · {fmt(t.amount)}
                    </span>
                    <Select value={value} onValueChange={(v) => setRowOverride(t.id, v)}>
                      <SelectTrigger className="h-7 text-xs w-48"><SelectValue placeholder="Select home" /></SelectTrigger>
                      <SelectContent>
                        {isCompanyLevelRow(t) && (
                          <SelectItem value={COMPANY_LEVEL_VALUE}>{companyLevelInfo.label(llcKeyForRow(t))}</SelectItem>
                        )}
                        {[...options].sort(byFacilityOrder).map(f => (
                          <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {isOverridden && (
                      <Badge variant="outline" className="text-[10px] shrink-0 bg-amber-50 text-amber-700 border-amber-200">
                        overridden
                      </Badge>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Code {count} transaction{count === 1 ? "" : "s"}?</DialogTitle>
            <DialogDescription>
              {useAssignHome
                ? `This will write one allocation per transaction using the category and home selected above, and mark each transaction coded. Rows using different homes are shown as overridden above — review before confirming.`
                : useCensusSplit
                  ? `This will split each transaction across its company's homes by resident census and mark each coded.`
                  : `This will code ${count} transaction${count === 1 ? "" : "s"} and mark ${count === 1 ? "it" : "them"} coded.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button onClick={() => { setConfirmOpen(false); applyMutation.mutate(); }}>
              Confirm — Code {count}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BulkResultDialog
        result={result}
        onClose={() => {
          const res = result;
          setResult(null);
          // Drop successfully-coded ids from the parent selection; keep skipped
          // rows selected so the user can adjust and retry.
          onDone(res ? res.coded.map(t => t.id) : []);
        }}
      />
    </>
  );
}

// "Apply rules to existing" — sweeps EVERY transaction still sitting in the
// pending_coding queue through the deployed apply_vendor_rules RPC.
//
// Always two calls: a dry run first (the RPC's own default), whose counts are
// shown in a confirm dialog, then the real run only if the user accepts. That
// keeps a rule with an over-broad match_pattern from silently coding hundreds
// of transactions before anyone can look at the numbers.
function ApplyVendorRulesButton() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [preview, setPreview] = useState(null);

  const dryRunMutation = useMutation({
    mutationFn: () => applyVendorRules({ dryRun: true }),
    onSuccess: (counts) => setPreview(counts),
    onError: (err) =>
      toast({ title: "Could not preview vendor rules", description: err.message, variant: "destructive" }),
  });

  const commitMutation = useMutation({
    mutationFn: () => applyVendorRules({ dryRun: false }),
    onSuccess: (counts) => {
      setPreview(null);
      // Same hierarchical invalidation the coding modal uses — refreshes the
      // queue, the coded list, and the allocation-backed views in one shot.
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      toast({ title: "Vendor rules applied", description: describeApplyResult(counts) });
    },
    onError: (err) =>
      toast({ title: "Could not apply vendor rules", description: err.message, variant: "destructive" }),
  });

  const busy = dryRunMutation.isPending || commitMutation.isPending;
  // "Nothing to do" is about what would be WRITTEN, not what was examined. A
  // rule can match hundreds of rows and still change nothing: the vendor is
  // already stamped and the LLC has several active facilities, so there's no
  // single home to pick. Offering an "Apply" button for a guaranteed no-op just
  // teaches people the feature is broken.
  const nothingToDo = !!preview && preview.vendorFilled === 0 && preview.fullyCoded === 0;
  // Every matching row was skipped because its bank account is manual-only.
  const onlyManualOnly = !!preview && preview.manualOnlySkipped > 0 && preview.needsFacility === 0;

  return (
    <>
      <Button
        variant="outline"
        className="h-8 text-xs gap-1.5"
        disabled={busy}
        onClick={() => dryRunMutation.mutate()}
      >
        {dryRunMutation.isPending ? (
          <><Loader2 className="w-3.5 h-3.5 animate-spin" />Checking rules…</>
        ) : (
          <><Wand2 className="w-3.5 h-3.5" />Apply rules to existing</>
        )}
      </Button>

      <Dialog open={!!preview} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Apply vendor rules?</DialogTitle>
            <DialogDescription>
              {preview?.examined === 0
                ? "No pending transaction matches an active vendor rule. Nothing to apply."
                : nothingToDo && onlyManualOnly
                  ? `${preview?.examined} pending transaction${preview?.examined === 1 ? "" : "s"} match an active rule, but ${preview?.manualOnlySkipped === 1 ? "it is" : "all are"} skipped: ${MANUAL_ONLY_SKIP_REASON}.`
                : nothingToDo
                  ? `${preview?.examined} pending transaction${preview?.examined === 1 ? "" : "s"} match an active rule, but there is nothing left to write — their vendor is already set and their LLC has more than one active facility, so a person has to pick the home.`
                  : `Dry run examined ${preview?.examined} transaction${preview?.examined === 1 ? "" : "s"} that match an active rule.`}
            </DialogDescription>
          </DialogHeader>

          {preview && preview.examined > 0 && (
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between p-2 rounded-md bg-muted/40">
                <span>Vendors that would be identified</span>
                <span className="font-semibold">{preview.vendorFilled}</span>
              </div>
              <div className="flex items-center justify-between p-2 rounded-md bg-emerald-50 text-emerald-700">
                <span>Fully coded (category + home)</span>
                <span className="font-semibold">{preview.fullyCoded}</span>
              </div>
              <div className="flex items-center justify-between p-2 rounded-md bg-amber-50 text-amber-700">
                <span>Still need a home</span>
                <span className="font-semibold">{preview.needsFacility}</span>
              </div>
              {preview.manualOnlySkipped > 0 && (
                <div className="flex items-center justify-between p-2 rounded-md bg-muted/40">
                  <span>Skipped: {MANUAL_ONLY_SKIP_REASON}</span>
                  <span className="font-semibold">{preview.manualOnlySkipped}</span>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                "Need a home" rows stay in this queue — their LLC has more than one active
                facility, so a person has to pick. Nothing has been written yet.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setPreview(null)} disabled={commitMutation.isPending}>
              Cancel
            </Button>
            <Button
              onClick={() => commitMutation.mutate()}
              disabled={commitMutation.isPending || nothingToDo}
            >
              {commitMutation.isPending ? "Applying…" : "Apply rules"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// One collapsible group in the pending queue (Section A/B/C). `accent` colors
// the header band; `onAcceptAll` is omitted for Section C (no accept-all —
// "needs review" is unchanged existing behavior). Confirmation reuses the
// same "shows a count, confirm to proceed" pattern as BulkCodeBar's dialog.
function QueueSection({ id, title, subtitle, accent, rows, open, onToggle, onAcceptAll, acceptLabel, acceptPending, acceptDisabled, renderRow, colSpan }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Rows drawn so far (see SECTION_RENDER_STEP). Accept-all, select-all and the
  // count badge still use the FULL `rows`; only the DOM is windowed.
  const [shown, setShown] = useState(SECTION_RENDER_STEP);
  const hidden = Math.max(0, rows.length - shown);
  const accentClasses = {
    green: "bg-emerald-50 border-emerald-200 text-emerald-800",
    amber: "bg-amber-50 border-amber-200 text-amber-800",
    neutral: "bg-muted/40 border-border text-foreground",
  }[accent] || "bg-muted/40 border-border text-foreground";

  return (
    <>
      <TableRow className={`${accentClasses} hover:${accentClasses.split(" ")[0]}`}>
        <TableCell colSpan={colSpan} className="py-2">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={onToggle}
              className="flex items-center gap-1.5 font-semibold text-sm"
              aria-expanded={open}
            >
              {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              {title}
              <Badge variant="outline" className={`ml-1 ${accentClasses}`}>{rows.length}</Badge>
            </button>
            {subtitle && <span className="text-[11px] font-normal opacity-80">{subtitle}</span>}
            {onAcceptAll && rows.length > 0 && (
              <Button
                size="sm"
                className="h-7 text-xs ml-auto"
                disabled={acceptPending || acceptDisabled}
                title={acceptDisabled ? "Pick a home for every row below before accepting" : undefined}
                onClick={() => setConfirmOpen(true)}
              >
                {acceptPending ? "Applying…" : (acceptLabel || `Accept all ${rows.length}`)}
              </Button>
            )}
          </div>
        </TableCell>
      </TableRow>
      {open && rows.slice(0, shown).map(renderRow)}
      {open && hidden > 0 && (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={colSpan} className="py-2 text-center">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => setShown((n) => n + SECTION_RENDER_STEP)}
            >
              Show {Math.min(SECTION_RENDER_STEP, hidden).toLocaleString()} more ({hidden.toLocaleString()} not shown)
            </Button>
          </TableCell>
        </TableRow>
      )}

      {onAcceptAll && (
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Code {rows.length} transaction{rows.length === 1 ? "" : "s"}?</DialogTitle>
              <DialogDescription>
                This applies the suggested category/facility shown for each row in "{title}" and marks
                each transaction coded.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button>
              <Button onClick={() => { setConfirmOpen(false); onAcceptAll(); }}>
                Confirm — Code {rows.length}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

// Per-row facility/home picker for the "needs a home" (A2 / B2) groups. A
// vendor rule or check_register row supplies a CATEGORY, never a facility —
// so these rows are NEVER one-click; a human picks the home for each one
// before "Accept all" is even enabled (see acceptDisabled above).
// The pending queue's own filter (debits/transfers still to code). Shared by the
// header total and the per-LLC landing counts so the two always agree.
const PENDING_QUEUE_BASE = Object.freeze({ status: PENDING_CODING_STATUS, direction: { $ne: "credit" } });

// Landing list shown when no LLC and no month are chosen: every LLC with
// pending rows, its count, and a button that opens that LLC (all months).
function PendingByLlcList({ llcs, llcCounts, loading, total, onOpen }) {
  if (loading) {
    return <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  const { rows, sum, remainder } = buildLlcCountRows(llcs, llcCounts?.counts || new Map(), total);
  if (rows.length === 0 && remainder === 0) {
    return <EmptyState icon={Code2} title="Queue empty" description="No transactions pending coding." />;
  }
  return (
    <div>
      <div className="px-4 pt-4 pb-2">
        <p className="text-sm font-medium">Pending coding by LLC</p>
        <p className="text-xs text-muted-foreground">
          Open an LLC to code its pending transactions (all months), or choose a month above.
        </p>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>LLC</TableHead>
            <TableHead className="text-right">Pending</TableHead>
            <TableHead className="w-28" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ llc, code, count }) => (
            <TableRow key={code}>
              <TableCell className="text-sm">
                <span className="font-medium">{llcShortName(llc)}</span>
                <span className="ml-2 text-xs text-muted-foreground">{code}</span>
              </TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{count.toLocaleString()}</TableCell>
              <TableCell className="text-right">
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onOpen(code)}>
                  Open
                </Button>
              </TableCell>
            </TableRow>
          ))}
          {remainder > 0 && (
            <TableRow>
              <TableCell className="text-sm text-muted-foreground italic">Not linked to an LLC</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{remainder.toLocaleString()}</TableCell>
              <TableCell />
            </TableRow>
          )}
          <TableRow className="bg-muted/30 hover:bg-muted/30">
            <TableCell className="text-sm font-medium">Total</TableCell>
            <TableCell className="text-right font-bold tabular-nums">{(sum + remainder).toLocaleString()}</TableCell>
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}

function HomePickerRow({ t, facilities, llcKeyForRow, value, onChange, colSpan }) {
  const { options } = facilityOptionsForTransaction(facilities, { ...t, llc_id: llcKeyForRow(t) });
  return (
    <TableRow className="bg-amber-50/40 hover:bg-amber-50/40">
      <TableCell />
      <TableCell colSpan={colSpan - 1} className="py-1.5">
        <div className="flex items-center gap-2 text-[11px] text-amber-800">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="shrink-0">Pick a home for this row:</span>
          <Select value={value || ""} onValueChange={onChange}>
            <SelectTrigger className="h-7 text-xs w-56"><SelectValue placeholder="Select home" /></SelectTrigger>
            <SelectContent>
              {[...options].sort(byFacilityOrder).map((f) => (
                <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </TableCell>
    </TableRow>
  );
}

export default function ExpenseCoding() {
  const qc = useQueryClient();
  const [llcFilter, setLlcFilterRaw] = useState("all");
  // Bank account filter: only offered when the selected LLC has more than one
  // active account. Reset to "All accounts" whenever the LLC changes.
  const [bankAccountFilter, setBankAccountFilter] = useState(ALL_ACCOUNTS);
  const setLlcFilter = (value) => { setLlcFilterRaw(value); setBankAccountFilter(ALL_ACCOUNTS); };
  // Statement month, filtered in the database on transaction_date (statement_month
  // is blank on every row imported since 2026-09-11, so it can't be the key).
  // Defaults to the current month so the page opens on a bounded set.
  const [monthFilter, setMonthFilter] = useState(() => todayLA().slice(0, 7));
  const monthOptions = useMemo(() => recentMonthOptions(), []);
  const [vendorSearch, setVendorSearch] = useState("");
  const [missingReceiptOnly, setMissingReceiptOnly] = useState(false);
  const [coding, setCoding] = useState(null);
  const [returnedItem, setReturnedItem] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  // LLC list is needed BEFORE the queue query: the LLC filter is applied in the
  // database, and older rows may hold the LLC's entity id instead of its
  // canonical llc_id, so the server filter matches either form.
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const llcFilterKeys = useMemo(() => {
    if (llcFilter === "all") return null;
    const match = llcs.find(l => l.llc_id === llcFilter || l.id === llcFilter);
    return Array.from(new Set([llcFilter, match?.llc_id, match?.id].filter(Boolean)));
  }, [llcFilter, llcs]);
  const monthRange = monthFilter === "all" ? null : monthDateRange(monthFilter);
  // Never load the whole pending set (5,000+ debits since the October import):
  // the queue only loads once it is narrowed to an LLC or a month (or both).
  const isScoped = !!llcFilterKeys || !!monthRange;

  // Total pending debits across every LLC and month, for the header. A
  // head-only count: no rows cross the wire.
  const { data: pendingAllTotal = null } = useQuery({
    queryKey: ["bank-transactions", "coding-queue-total"],
    queryFn: () => base44.entities.BankTransaction.count(PENDING_QUEUE_BASE),
  });

  // Landing list (All LLCs + All months): pending count per LLC, counts only.
  // Same filter as the header total, so the list adds up to it.
  const llcCodesKey = useMemo(() => llcs.map((l) => l.llc_id).filter(Boolean).sort().join(","), [llcs]);
  const { data: llcCounts = null, isLoading: llcCountsLoading } = useQuery({
    queryKey: ["bank-transactions", "coding-queue-llc-counts", llcCodesKey],
    enabled: !isScoped && llcs.length > 0,
    queryFn: () => pendingCountsByLlc(llcCodesKey.split(","), PENDING_QUEUE_BASE),
  });

  const { data: queue = EMPTY_QUEUE, isLoading: queueLoading } = useQuery({
    queryKey: ["bank-transactions", "coding-queue", llcFilterKeys, monthRange?.start || "all"],
    enabled: isScoped,
    // Expense coding handles DEBITS (money out) only. Incoming deposits (credits)
    // are matched to AR invoices on the Deposit Matching page, not coded here, so
    // exclude them from this queue. Sign-of-amount is the authoritative signal
    // (see isDepositTransaction).
    //
    // The whole pending_coding set is loaded, PAGINATED. This used to be a single
    // unpaginated filter() call, which Supabase silently capped at 1000 rows: with
    // 1,762 pending rows sorted newest-first, everything older than the 1000th row
    // never reached the client at all. Because search and select-all both run
    // client-side over whatever is loaded, that cap meant searching "SMUD" missed
    // the older matches entirely and "select all + bulk code" quietly skipped
    // them — the queue looked finished while months of rows sat uncoded.
    queryFn: async () => {
      // Credits are dropped in the DB rather than after the fetch. direction is
      // NOT NULL and CHECK-constrained to ('credit','debit','transfer'), so
      // `$ne: "credit"` keeps debits and transfers — a strict SUPERSET of what
      // isDepositTransaction() calls a non-deposit, since it also treats a
      // transfer with a positive amount as a deposit. The client-side filter
      // below stays the authority on that edge, so this prefilter cannot drop a
      // row the page would otherwise show; it just stops ~475 pending credits
      // being paged across the wire and thrown away (1,762 rows fetched -> 1,287).
      // PENDING_CODING_STATUS (src/lib/codingQueue.js) is the SAME "still
      // needs coding" literal the Payee Matching queue's RPC filters on
      // (bt.status = 'pending_coding' in run_payee_auto_match /
      // find_payee_matches) — one flag, both queues, so coding a transaction
      // here also removes it from Payee Matching's scan and vice versa.
      const pending = {
        ...PENDING_QUEUE_BASE,
        // Scope, applied in the database (undefined = no constraint).
        llc_id: llcFilterKeys ? { $in: llcFilterKeys } : undefined,
        transaction_date: monthRange ? { $gte: monthRange.start, $lte: monthRange.end } : undefined,
      };
      const [rows, pendingTotal] = await Promise.all([
        fetchAllPending(pending),
        // Counted with the SAME filter as the fetch, so loadedPending and
        // pendingTotal stay comparable and the truncation guard below keeps
        // meaning what it says.
        base44.entities.BankTransaction.count(pending),
      ]);
      return {
        transactions: rows.filter(t => !isDepositTransaction(t)),
        loadedPending: rows.length,
        pendingTotal,
      };
    },
  });
  // A disabled query reports isLoading=false in v5 but has no data; only show
  // the spinner while a scoped load is actually running.
  const isLoading = isScoped && queueLoading;
  const transactions = isScoped ? queue.transactions : EMPTY_QUEUE.transactions;
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: categories = [] } = useQuery({ queryKey: ["expense-categories"], queryFn: () => filterAll("ExpenseCategory", { active: true }, "code") });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });
  const { data: cardholders = [] } = useQuery({ queryKey: ["cardholders"], queryFn: () => base44.entities.CardHolder.list() });
  const { data: cardholderContacts = [] } = useQuery({ queryKey: ["cardholder-contacts"], queryFn: () => base44.entities.CardHolderContact.list() });
  const { data: bankAccounts = [] } = useQuery({ queryKey: ["bank-accounts", "all"], queryFn: () => base44.entities.BankAccount.list() });
  const { data: vendorRules = [] } = useQuery({ queryKey: ["vendor-rules"], queryFn: () => base44.entities.VendorRule.list() });
  // Shares VendorCombobox/CodingModal's cache key — a cache read, not an
  // extra round trip, once the modal or bulk bar has fetched it once.
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors", "coding-combobox"],
    queryFn: async () => listAll("Vendor", "display_name"), // same cache as VendorCombobox: every vendor
  });
  // Every check_register row (any status) — Section B needs to exclude
  // voided checks explicitly, not just read "outstanding" ones, since a
  // check can be a "known payee" whether it's outstanding or already cleared.
  const { data: checkRegisterRows = [] } = useQuery({
    queryKey: ["check-register-all"],
    queryFn: () => listAll("CheckRegister", "-check_date"),
  });
  const vendorById = useMemo(() => Object.fromEntries(vendors.map((v) => [v.id, v])), [vendors]);
  const checkRegisterIndex = useMemo(() => buildCheckRegisterIndex(checkRegisterRows), [checkRegisterRows]);

  // Section collapse state — per-user, component-lifetime only (no
  // persistence). All five default expanded.
  const [sectionOpen, setSectionOpen] = useState({ A1: true, A2: true, B1: true, B2: true, C: true });
  const toggleSection = (id) => setSectionOpen((prev) => ({ ...prev, [id]: !prev[id] }));
  const [sectionAcceptResult, setSectionAcceptResult] = useState(null);
  // Per-row facility picks for the "needs a home" groups (A2/B2) — cleared on
  // accept. Accept-all for a group stays disabled until every row in it has
  // an entry here (see acceptDisabled below).
  const [a2Homes, setA2Homes] = useState({});
  const [b2Homes, setB2Homes] = useState({});

  const cardholderByLastFour = useMemo(() => {
    const map = {};
    cardholders.forEach(ch => {
      if (ch.card_last_four) map[ch.card_last_four] = ch;
    });
    return map;
  }, [cardholders]);

  // Active contacts grouped by parent CardHolder id, so the table can render
  // who to follow up with about a charge. Inactive contacts (active === false)
  // are excluded — they no longer answer for the card. Sorted by name for
  // stable display order (the first name shown anchors the "+N" suffix).
  const contactsByCardholderId = useMemo(() => {
    const map = {};
    cardholderContacts
      .filter(c => c.active !== false && c.cardholder_id)
      .forEach(c => {
        if (!map[c.cardholder_id]) map[c.cardholder_id] = [];
        map[c.cardholder_id].push(c);
      });
    for (const k of Object.keys(map)) {
      map[k].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    }
    return map;
  }, [cardholderContacts]);

  // Map BankAccount.id → record for table display (Bank column).
  const bankAccountById = useMemo(
    () => Object.fromEntries(bankAccounts.map(b => [b.id, b])),
    [bankAccounts]
  );

  // Helpers for LLC display + filter. Per CLAUDE.md §3 rule 3, records store
  // the canonical custom llc_id (e.g. "LLC-0001"). Some legacy records may
  // still hold the entity id; match either form defensively (same pattern as
  // PR #37 / #43 / #59).
  // Stable across renders (useCallback) — it is a dependency of the grouping
  // memo below, and a fresh function every render made that memo re-classify
  // every row on every keystroke and every checkbox click.
  const llcKeyForRow = useCallback((t) => {
    if (!t.llc_id) {
      const acct = bankAccountById[t.bank_account_id];
      return acct?.llc_id || null;
    }
    return t.llc_id;
  }, [bankAccountById]);
  const llcByKey = useMemo(() => {
    const m = new Map();
    for (const l of llcs) {
      if (l.id) m.set(l.id, l);
      if (l.llc_id) m.set(l.llc_id, l);
    }
    return m;
  }, [llcs]);
  // Returns { label, code } for the LLC cell. `label` is what shows in the
  // cell — the LLC.name when available (e.g. "Abounding Peace LLC") because
  // that's the form bookkeepers think in. `code` is the canonical custom
  // llc_id (e.g. "LLC-0001") surfaced via title-tooltip for verification
  // without widening the column.
  const llcDisplay = (key) => {
    if (!key) return { label: "—", code: null };
    const match = llcByKey.get(key);
    return {
      // Operating (DBA) name when the LLC has one, else the legal name.
      label: llcShortName(match || key),
      code: match?.llc_id || (match?.id ? `(no canonical code; entity id ${match.id})` : key),
    };
  };

  // Rows after the LLC / search / receipt filters, BEFORE the bank-account
  // filter. The account dropdown's per-account counts come from this set so each
  // count equals what choosing that account would show.
  const filteredBeforeAccount = useMemo(() => transactions.filter(t => {
    if (llcFilter !== "all") {
      // Match against both formats (canonical or entity id) on the row's effective LLC key.
      const rowKey = llcKeyForRow(t);
      if (rowKey !== llcFilter) {
        // Also allow match if the filter value is the entity id and the row stores the canonical (or vice versa).
        const filterLlc = llcByKey.get(llcFilter);
        const rowLlc = llcByKey.get(rowKey);
        if (!filterLlc || !rowLlc || filterLlc.id !== rowLlc.id) return false;
      }
    }
    // No facility filter here: this queue holds only UNCODED rows, and a
    // transaction gets its home (transaction_allocation.facility_id) when it is
    // coded — bank_transaction.facility_id is never populated. Scope by LLC.
    if (missingReceiptOnly && t.receipt_url) return false;
    if (vendorSearch) {
      const q = vendorSearch.toLowerCase();
      return (t.vendor_name || "").toLowerCase().includes(q) || (t.description || "").toLowerCase().includes(q);
    }
    return true;
  }), [transactions, llcFilter, vendorSearch, missingReceiptOnly, llcByKey, llcKeyForRow]);

  // Active bank accounts of the selected LLC; the dropdown appears only when there is more than one.
  const llcAccounts = useMemo(() => activeAccountsForLlc(bankAccounts, llcFilterKeys), [bankAccounts, llcFilterKeys]);
  const showBankAccountFilter = shouldShowBankAccountFilter(llcAccounts);
  const accountCounts = useMemo(() => countRowsByAccount(filteredBeforeAccount), [filteredBeforeAccount]);
  // Everything downstream (grouping, group counts, select-all, every Accept all)
  // reads `filtered`, so the account filter applies to all of it at once.
  const filtered = useMemo(
    () => applyBankAccountFilter(filteredBeforeAccount, bankAccountFilter, llcAccounts),
    [filteredBeforeAccount, bankAccountFilter, llcAccounts]
  );

  // Only non-reconciled rows are selectable (reconciled rows can't be recoded).
  // `filtered` spans the ENTIRE pending set (see fetchAllPending), so this — and
  // therefore select-all and bulk code — covers every matching pending row, not
  // just the ones near the top of the list.
  const selectableFiltered = useMemo(() => filtered.filter(t => !t.reconciled), [filtered]);

  // Truncation guard. The paginated fetch stops only once a page comes back
  // empty, so these should always agree; if they ever diverge, the page says so
  // out loud instead of quietly hiding rows the way the old capped fetch did.
  const isTruncated = isScoped && !isLoading && queue.loadedPending < queue.pendingTotal;

  // Prune selection to what's still in the filtered/visible set. Keeps the count
  // honest when filters change or coded rows drop off after a bulk run.
  const visibleSelected = useMemo(
    () => selectableFiltered.filter(t => selectedIds.has(t.id)),
    [selectableFiltered, selectedIds]
  );
  const allVisibleSelected = selectableFiltered.length > 0 && visibleSelected.length === selectableFiltered.length;
  const someVisibleSelected = visibleSelected.length > 0 && !allVisibleSelected;

  const toggleRow = (id) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Select-all is only offered when it can mean ALL. While the load is short of
  // the DB count, `filtered` is a partial view of the pending set, so ticking
  // this box would mean "the rows that happened to arrive" — and bulk code would
  // under-apply while BulkResultDialog reported success for an incomplete job.
  // That is precisely the failure the paginated fetch exists to prevent, so the
  // banner isn't left to carry it alone: the control is switched off.
  const selectAllDisabled = selectableFiltered.length === 0 || isTruncated;

  // Select/deselect EVERY row matching the current filters and search — the full
  // filtered dataset, not a rendered window. Searching "SMUD" and hitting this
  // selects every pending SMUD row regardless of date, so bulk code covers them.
  const toggleSelectAll = () => {
    if (selectAllDisabled) return;
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        // Deselect only the currently visible rows.
        selectableFiltered.forEach(t => next.delete(t.id));
      } else {
        selectableFiltered.forEach(t => next.add(t.id));
      }
      return next;
    });
  };

  const isNarrowed = filtered.length !== transactions.length;
  const accountScoped = showBankAccountFilter && bankAccountFilter !== ALL_ACCOUNTS && llcAccounts.some((a) => a.id === bankAccountFilter);

  // ── Queue grouping (Sections A1/A2/B1/B2/C) ─────────────────────────────────
  // Classifies every row currently shown (`filtered`, respecting the existing
  // LLC/facility/search/receipt filters) into:
  //   A1 - vendor rule matches AND a facility is already resolvable (LLC has
  //        one home, the rule has a fixed facility_id, or the rule is
  //        split_by_census). One-click "Accept all".
  //   A2 - vendor rule matches but NO facility is resolvable without a human
  //        (multi-home LLC, no fixed facility on the rule). Needs a per-row
  //        home pick before "Accept all" is enabled.
  //   B1 - the row's check_number has an EXACT, non-voided check_register
  //        match on (check_number + llc_id) AND every allocation it would
  //        write already carries a facility_id. One-click "Accept all".
  //   B2 - same check match, but the facility isn't resolvable (multi-home
  //        LLC and the check carries no per-line facility). Needs a per-row
  //        home pick.
  //   C  - needs review (existing, unchanged behavior) — also every row with
  //        no check_number, or a check_number with no register match: never
  //        guessed into B.
  // HARD RULE enforced in expenseCodingGroups.js: nothing here ever writes an
  // allocation with a null/blank facility_id. Reconciled rows are excluded
  // from every "Accept all" candidate list (they can't be recoded) but still
  // display under whichever section they'd otherwise classify into.
  // Company-level companies (flagged, or zero homes): rows are always "ready" and
  // coded with a blank home. See src/lib/companyLevelCoding.js.
  const companyLevelInfo = useMemo(() => buildCompanyLevelChecker(llcs, facilities), [llcs, facilities]);
  // Manual-only bank accounts (e.g. Chase 1053 Bed Lease): rows never reach a "ready" group.
  const isManualOnlyRow = useMemo(() => buildManualOnlyChecker(bankAccounts), [bankAccounts]);

  const groupedQueue = useMemo(() => {
    const A1 = [];
    const A2 = [];
    const B1 = [];
    const B2 = [];
    const C = [];
    for (const t of filtered) {
      if (t.reconciled) {
        C.push({ t });
        continue;
      }
      const classified = classifyPendingRow(t, { vendorRules, checkRegisterIndex, llcKeyForRow, facilities, isCompanyLevel: companyLevelInfo.isCompanyLevel, isManualOnly: isManualOnlyRow });
      if (classified.section === "A1") A1.push({ t, ...classified });
      else if (classified.section === "A2") A2.push({ t, ...classified });
      else if (classified.section === "B1") B1.push({ t, ...classified });
      else if (classified.section === "B2") B2.push({ t, ...classified });
      else C.push({ t });
    }
    return { A1, A2, B1, B2, C };
  }, [filtered, vendorRules, checkRegisterIndex, facilities, llcKeyForRow, companyLevelInfo, isManualOnlyRow]);

  const acceptAllMutation = useMutation({
    mutationFn: async ({ section, items, homes }) => {
      const coded = [];
      const skipped = [];
      for (const item of items) {
        if (item.t.reconciled) {
          skipped.push({ tx: item.t, reason: "reconciled — cannot modify" });
          continue;
        }
        const overrideFacilityId = homes ? homes[item.t.id] : null;
        const outcome = section === "A1" || section === "A2"
          ? await codeTransactionFromVendorRule(item.t, item.ruleMatch, { vendors, staff, facilities, llcKeyForRow, categories, isCompanyLevel: companyLevelInfo.isCompanyLevel, isManualOnly: isManualOnlyRow }, overrideFacilityId)
          : await codeTransactionFromCheckRegister(item.t, item.checkMatch, { facilities, llcKeyForRow, vendorById, isCompanyLevel: companyLevelInfo.isCompanyLevel, isManualOnly: isManualOnlyRow }, overrideFacilityId);
        if (outcome.coded) coded.push(item.t);
        else skipped.push({ tx: item.t, reason: outcome.reason });
      }
      return { coded, skipped, section };
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["transaction-allocations"] });
      qc.invalidateQueries({ queryKey: ["finance-alerts"] });
      qc.invalidateQueries({ queryKey: ["check-register-all"] });
      qc.invalidateQueries({ queryKey: ["check-clearing-matches"] });
      // Drop the coded rows' picks — a coded row leaves the queue entirely,
      // and a skipped row's pick isn't cleared so the coder doesn't have to
      // re-pick a home for a row that just failed validation for another reason.
      const codedIds = new Set(res.coded.map((t) => t.id));
      if (res.section === "A2") {
        setA2Homes((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !codedIds.has(id))));
      } else if (res.section === "B2") {
        setB2Homes((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !codedIds.has(id))));
      }
      setSectionAcceptResult(res);
    },
  });

  return (
    <div>
      <PageHeader
        title="Expense Coding"
        description={
          isLoading
            ? "Loading pending transactions…"
            : pendingAllTotal == null
              ? "Transactions pending categorization"
              : `${pendingAllTotal.toLocaleString()} transactions pending categorization across all LLCs`
        }
      />

      {/* Rides the worker is repaying that are still sitting on Transportation.
          Collapsed, self-gating, and renders nothing when the list is empty. */}
      <RideAdvanceRecodeQueue staffList={staff} />

      {isTruncated && (
        <div className="mb-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            Only {queue.loadedPending.toLocaleString()} of {queue.pendingTotal.toLocaleString()} pending
            transactions loaded. Search covers the loaded rows only, and select-all has been switched off
            so a bulk run can't quietly apply to just some of your matches — reload the page before bulk
            coding.
          </span>
        </div>
      )}

      <div className="flex flex-wrap gap-3 mb-4">
        <Select value={llcFilter} onValueChange={setLlcFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All LLCs" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {/* Emit canonical custom llc_id (CLAUDE.md §3 rule 3); the filter logic above also accepts entity-id format defensively. */}
            {[...llcs].sort((a, b) => llcShortName(a).localeCompare(llcShortName(b))).map(l => (
              <SelectItem key={l.id} value={l.llc_id || l.id}>{l.llc_id || l.id} — {llcShortName(l)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={monthFilter} onValueChange={setMonthFilter}>
          <SelectTrigger className="w-40 h-8 text-xs" aria-label="Statement month"><SelectValue placeholder="Month" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {monthOptions.map(m => (
              <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {showBankAccountFilter && (
          <Select value={accountScoped ? bankAccountFilter : ALL_ACCOUNTS} onValueChange={setBankAccountFilter}>
            <SelectTrigger className="w-72 h-8 text-xs" aria-label="Bank account"><SelectValue placeholder="All accounts" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ACCOUNTS}>All accounts ({filteredBeforeAccount.length.toLocaleString()})</SelectItem>
              {llcAccounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {bankAccountLabel(a, llcShortName(llcByKey.get(a.llc_id) || a.llc_id))} ({(accountCounts.get(a.id) || 0).toLocaleString()})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Search vendor or description..." value={vendorSearch} onChange={e => setVendorSearch(e.target.value)} className="pl-8 h-8 text-xs" />
        </div>
        <button
          onClick={() => setMissingReceiptOnly(!missingReceiptOnly)}
          className={`px-3 h-8 rounded-md text-xs font-medium transition-colors border ${
            missingReceiptOnly
              ? "bg-red-100 border-red-300 text-red-700"
              : "bg-background border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          Missing Receipts
        </button>
        <ApplyVendorRulesButton />
      </div>

      {!isLoading && transactions.length > 0 && (
        <div className="mb-3 text-xs text-muted-foreground">
          {isNarrowed
            ? `Showing ${filtered.length.toLocaleString()} of ${transactions.length.toLocaleString()} pending transactions in this LLC / month${accountScoped ? " / bank account" : ""}`
            : `Showing all ${transactions.length.toLocaleString()} pending transactions in this LLC / month`}
          {/* Only claim full coverage when the load is actually complete — while
              truncated, select-all is disabled and covers nothing. */}
          {selectableFiltered.length > 0 && (
            isTruncated
              ? <> · select-all unavailable until every pending row is loaded</>
              : <> · select-all covers all {selectableFiltered.length.toLocaleString()} matching</>
          )}
          {visibleSelected.length > 0 && (
            <> · <span className="font-medium text-foreground">{visibleSelected.length.toLocaleString()} selected</span></>
          )}
        </div>
      )}

      {visibleSelected.length > 0 && (
        <BulkCodeBar
          selectedTransactions={visibleSelected}
          categories={categories}
          facilities={facilities}
          vendorRules={vendorRules}
          staff={staff}
          llcKeyForRow={llcKeyForRow}
          companyLevelInfo={companyLevelInfo}
          onDone={(codedIds) => setSelectedIds(prev => {
            const next = new Set(prev);
            codedIds.forEach(id => next.delete(id));
            return next;
          })}
        />
      )}

      <Card>
        <CardContent className="p-0">
          {!isScoped ? (
            <PendingByLlcList
              llcs={llcs}
              llcCounts={llcCounts}
              loading={llcCountsLoading || (llcs.length > 0 && !llcCounts)}
              total={pendingAllTotal}
              // Month stays on "All months": the LLC's whole pending queue opens.
              onOpen={(code) => setLlcFilter(code)}
            />
          ) : isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : filtered.length === 0 ? (
            <EmptyState icon={Code2} title="Queue empty" description="No transactions pending coding for this LLC and month." />
          ) : (
            <Table>
              <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allVisibleSelected ? true : (someVisibleSelected ? "indeterminate" : false)}
                    onCheckedChange={toggleSelectAll}
                    aria-label={
                      isTruncated
                        ? `Select all is unavailable — only ${queue.loadedPending.toLocaleString()} of ${queue.pendingTotal.toLocaleString()} pending transactions loaded. Reload before bulk coding.`
                        : `Select all ${selectableFiltered.length.toLocaleString()} matching pending transactions`
                    }
                    title={isTruncated ? "Reload the page to select every matching transaction" : undefined}
                    disabled={selectAllDisabled}
                  />
                </TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="whitespace-nowrap">LLC</TableHead>
                <TableHead className="whitespace-nowrap">Bank Account</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead className="whitespace-nowrap">Card Contact</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Receipt</TableHead>
                <TableHead className="w-20">Action</TableHead>
              </TableRow>
              </TableHeader>
              <TableBody>
              {(() => {
                const renderRow = (t) => {
                const matchedCard = t.card_last_four ? cardholderByLastFour[t.card_last_four] : null;
                const rowLlcKey = llcKeyForRow(t);
                const acct = bankAccountById[t.bank_account_id];
                return (
                <TableRow key={t.id} data-state={selectedIds.has(t.id) ? "selected" : undefined}>
                  <TableCell className="w-10">
                    {t.reconciled ? null : (
                      <Checkbox
                        checked={selectedIds.has(t.id)}
                        onCheckedChange={() => toggleRow(t.id)}
                        aria-label="Select transaction"
                      />
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                    {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                  </TableCell>
                  {(() => {
                    const llc = llcDisplay(rowLlcKey);
                    return (
                      <TableCell className="text-xs whitespace-nowrap" title={llc.code || ""}>
                        {llc.label}
                      </TableCell>
                    );
                  })()}
                  <TableCell className="text-xs whitespace-nowrap">
                    {acct ? `${acct.bank_name} •${acct.last_four || "????"}` : "—"}
                  </TableCell>
                  <TableCell className="text-sm max-w-xs truncate" title={t.description || ""}>{t.description}</TableCell>
                  <TableCell>
                    {t.vendor_name
                      ? <Badge variant="outline" className="text-xs">{t.vendor_name}</Badge>
                      : <span className="text-xs text-muted-foreground italic">Not set</span>
                    }
                  </TableCell>
                  <TableCell>
                    {(() => {
                      // No card on this row (deposits, ACH, etc.) → em-dash.
                      if (!t.card_last_four) {
                        return <span className="text-xs text-muted-foreground">—</span>;
                      }
                      // Card matched. Look up its active contacts.
                      const contacts = matchedCard ? (contactsByCardholderId[matchedCard.id] || []) : [];
                      if (contacts.length === 1) {
                        return (
                          <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200">
                            {contacts[0].name}
                          </Badge>
                        );
                      }
                      if (contacts.length > 1) {
                        const firstName = contacts[0].name;
                        const extra = contacts.length - 1;
                        const allNames = contacts.map(c => c.name).join("\n");
                        return (
                          <Badge
                            variant="outline"
                            className="text-xs bg-blue-50 text-blue-700 border-blue-200"
                            title={allNames}
                          >
                            {firstName} +{extra}
                          </Badge>
                        );
                      }
                      // Card matched but no contacts → fall back to nickname/last4.
                      if (matchedCard) {
                        return (
                          <span className="text-xs text-muted-foreground" title="No contacts assigned to this card">
                            {matchedCard.card_nickname || `····${t.card_last_four}`}
                          </span>
                        );
                      }
                      // card_last_four present but no matching CardHolder record.
                      return <span className="text-xs text-muted-foreground font-mono">····{t.card_last_four}</span>;
                    })()}
                  </TableCell>
                    <TableCell className="text-right font-semibold text-sm">{fmt(t.amount)}</TableCell>
                    <TableCell>
                      {t.receipt_url
                        ? <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs gap-1"><Paperclip className="w-3 h-3" />Attached</Badge>
                        : <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 text-xs">Missing</Badge>
                      }
                    </TableCell>
                    <TableCell>
                      {t.reconciled ? (
                        <Badge className="bg-gray-100 text-gray-700 text-xs flex w-fit">🔒 Reconciled</Badge>
                      ) : (
                        <div className="flex gap-1">
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setCoding(t)}>
                            Code
                          </Button>
                          {looksLikeReturnedItem(t) && (
                            <Button size="sm" variant="outline" className="h-7 text-xs border-amber-300 text-amber-800" onClick={() => setReturnedItem(t)}>
                              Returned deposit
                            </Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                  );
                };

                // A2/B2 "Accept all" stays disabled until every row in the
                // group has a home picked — never a one-click accept for a
                // row whose facility isn't actually known.
                const a2AllPicked = groupedQueue.A2.length > 0 && groupedQueue.A2.every((i) => !!a2Homes[i.t.id]);
                const b2AllPicked = groupedQueue.B2.length > 0 && groupedQueue.B2.every((i) => !!b2Homes[i.t.id]);

                const checkInfoRow = (t, checkMatch, key) => (
                  <TableRow key={key} className="bg-muted/20 hover:bg-muted/20">
                    <TableCell />
                    <TableCell colSpan={9} className="py-1 text-[11px] text-muted-foreground">
                      Check #{checkMatch.check_number} · Payee: {vendorById[checkMatch.vendor_id]?.display_name || "—"} ·{" "}
                      Category: {categories.find((c) => c.id === checkMatch.category_id)?.name || "—"}
                    </TableCell>
                  </TableRow>
                );

                return (
                  <>
                    <QueueSection
                      id="A1"
                      title="Suggested by vendor rules — ready to code"
                      subtitle="category + home both resolved"
                      accent="green"
                      rows={groupedQueue.A1}
                      open={sectionOpen.A1}
                      onToggle={() => toggleSection("A1")}
                      colSpan={10}
                      acceptPending={acceptAllMutation.isPending}
                      onAcceptAll={() => acceptAllMutation.mutate({ section: "A1", items: groupedQueue.A1 })}
                      acceptLabel={`Accept all ${groupedQueue.A1.length}`}
                      renderRow={({ t }) => renderRow(t)}
                    />
                    <QueueSection
                      id="A2"
                      title="Vendor rules — category suggested, needs a home"
                      subtitle="pick a home for every row to enable Accept all"
                      accent="amber"
                      rows={groupedQueue.A2}
                      open={sectionOpen.A2}
                      onToggle={() => toggleSection("A2")}
                      colSpan={10}
                      acceptPending={acceptAllMutation.isPending}
                      acceptDisabled={!a2AllPicked}
                      onAcceptAll={() => acceptAllMutation.mutate({ section: "A2", items: groupedQueue.A2, homes: a2Homes })}
                      acceptLabel={`Accept all ${groupedQueue.A2.length}`}
                      renderRow={({ t, ruleMatch }) => (
                        <React.Fragment key={`a2-wrap-${t.id}`}>
                          {renderRow(t)}
                          <TableRow className="bg-amber-50/20 hover:bg-amber-50/20">
                            <TableCell />
                            <TableCell colSpan={9} className="py-1 text-[11px] text-amber-800">
                              Suggested category: {categories.find((c) => c.id === ruleMatch.category_id)?.name || "—"} (rule: "{ruleMatch.match_pattern}")
                            </TableCell>
                          </TableRow>
                          <HomePickerRow
                            t={t}
                            facilities={facilities}
                            llcKeyForRow={llcKeyForRow}
                            value={a2Homes[t.id]}
                            onChange={(v) => setA2Homes((prev) => ({ ...prev, [t.id]: v }))}
                            colSpan={10}
                          />
                        </React.Fragment>
                      )}
                    />
                    <QueueSection
                      id="B1"
                      title="Checks with a known payee — ready to code"
                      subtitle="payee + category + home all known"
                      accent="green"
                      rows={groupedQueue.B1}
                      open={sectionOpen.B1}
                      onToggle={() => toggleSection("B1")}
                      colSpan={10}
                      acceptPending={acceptAllMutation.isPending}
                      onAcceptAll={() => acceptAllMutation.mutate({ section: "B1", items: groupedQueue.B1 })}
                      acceptLabel={`Accept all ${groupedQueue.B1.length}`}
                      renderRow={({ t, checkMatch }) => (
                        <React.Fragment key={`b1-wrap-${t.id}`}>
                          {renderRow(t)}
                          {checkInfoRow(t, checkMatch, `b1-info-${t.id}`)}
                        </React.Fragment>
                      )}
                    />
                    <QueueSection
                      id="B2"
                      title="Checks with a known payee — needs a home"
                      subtitle="payee known, but no facility on file — pick a home for every row to enable Accept all"
                      accent="amber"
                      rows={groupedQueue.B2}
                      open={sectionOpen.B2}
                      onToggle={() => toggleSection("B2")}
                      colSpan={10}
                      acceptPending={acceptAllMutation.isPending}
                      acceptDisabled={!b2AllPicked}
                      onAcceptAll={() => acceptAllMutation.mutate({ section: "B2", items: groupedQueue.B2, homes: b2Homes })}
                      acceptLabel={`Accept all ${groupedQueue.B2.length}`}
                      renderRow={({ t, checkMatch }) => (
                        <React.Fragment key={`b2-wrap-${t.id}`}>
                          {renderRow(t)}
                          {checkInfoRow(t, checkMatch, `b2-info-${t.id}`)}
                          <HomePickerRow
                            t={t}
                            facilities={facilities}
                            llcKeyForRow={llcKeyForRow}
                            value={b2Homes[t.id]}
                            onChange={(v) => setB2Homes((prev) => ({ ...prev, [t.id]: v }))}
                            colSpan={10}
                          />
                        </React.Fragment>
                      )}
                    />
                    <QueueSection
                      id="C"
                      title="Needs review"
                      accent="neutral"
                      rows={groupedQueue.C}
                      open={sectionOpen.C}
                      onToggle={() => toggleSection("C")}
                      colSpan={10}
                      renderRow={({ t }) => renderRow(t)}
                    />
                  </>
                );
              })()}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {coding && (
        <CodingModal
          transaction={coding}
          categories={categories}
          facilities={facilities}
          residents={residents}
          staff={staff}
          llcId={llcKeyForRow(coding)}
          companyLevelInfo={companyLevelInfo}
          onClose={() => setCoding(null)}
          onSaved={() => setCoding(null)}
        />
      )}

      {returnedItem && (
        <ReturnedDepositDialog transaction={returnedItem} facilities={facilities} onClose={() => setReturnedItem(null)} />
      )}

      <BulkResultDialog result={sectionAcceptResult} onClose={() => setSectionAcceptResult(null)} />
    </div>
  );
}