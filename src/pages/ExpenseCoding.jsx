import React, { useMemo, useState, useEffect, useRef } from "react";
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
import { findRegisterMatchesForTransaction, clearCheck } from "@/lib/checkClearingMatch";
import { byResidentName, byStaffName, byFacilityOrder, facilityOptionsForTransaction, matchVendorRuleForTransaction } from "@/lib/codingSort";
import { llcDisplayName } from "@/lib/llcDisplayNames";
import { isGiftCard1099Category, isGiftCard1099CategoryId, giftCardRowMissingWorker, allocationsHaveGiftCardWorkerGap } from "@/lib/contractorWelfare";
import {
  DEFAULT_MATCH_TYPE,
  DUPLICATE_RULE_MESSAGE,
  applyVendorRules,
  describeApplyResult,
  findRuleForPattern,
  isDuplicateRuleError,
  normalizeRulePattern,
} from "@/lib/vendorRules";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ── Coding-queue fetch ───────────────────────────────────────────────────────
// This queue used to load with `BankTransaction.filter({status:'pending_coding'})`
// and NO limit, which silently inherited Supabase's 1,000-row default cap: the
// newest 1,000 pending rows were fetched, ~220 deposits were then dropped
// client-side, and the page rendered 780. Everything older than that cut-off was
// invisible to search AND to select-all, so a bulk run quietly under-applied
// while BulkResultDialog reported success for an incomplete job.
//
// The fix pushes EVERY filter into Postgres and makes the cap visible instead of
// silent. The adapter's applyFilters has no ilike/$or and filter() takes no
// offset, so these queries go through the raw supabase client (already imported
// here for receipt uploads).
const CODING_QUEUE_BUDGET = 1000;

// Server-side mirror of isDepositTransaction() (src/lib/financeUtils.js).
// bank_transaction.direction is NOT NULL and CHECK-constrained to
// ('credit','debit','transfer'), and amount is NOT NULL CHECK (amount >= 0), so
// the helper's three branches collapse exactly to:
//   'debit'    → explicit non-deposit                     → keep
//   'credit'   → explicit deposit                         → drop
//   'transfer' → falls through to the sign test (amount > 0); under the >= 0
//                CHECK that is a deposit unless the amount is exactly 0 → keep
//                only amount <= 0.
// Excluding deposits in the DB (rather than after the fetch) is also what stops
// the row budget being spent on the ~475 pending credits this page never shows.
const NON_DEPOSIT_OR = "direction.eq.debit,and(direction.eq.transfer,amount.lte.0)";

// Quote a value for a PostgREST or()/in() list so commas, parens and spaces in
// LLC codes, ids or search terms can't break out of the filter grammar.
const pgQuote = (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

// Search term → an ilike pattern. Only the two characters that would escape the
// quoted-value grammar are stripped; `%` / `_` typed by a user stay as SQL
// wildcards, which can only ever WIDEN the match — this page's bug was silent
// misses, so a superset is the safe direction to err in.
const searchPattern = (term) => pgQuote(`%${term.replace(/["\\]/g, "")}%`);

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

export function AllocationRow({ alloc, categories, facilities, residents, staff, onChange, onRemove }) {
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const selectedFacility = facilities.find(f => f.id === alloc.facility_id);
  // Gift-card / cash (1099-reportable) allocations MUST name the worker the
  // gift card was for, so the amount can roll into that worker's 1099.
  const selectedCategory = categories.find(c => c.id === alloc.expense_category_id);
  const needsWorker = isGiftCard1099Category(selectedCategory);
  const workerMissing = giftCardRowMissingWorker(categories, alloc);
  const sortedFacilities = [...facilities].sort(byFacilityOrder);
  const sortedResidents = [...residents].sort(byResidentName);
  const sortedStaff = [...staff].filter(s => s.status === "active").sort(byStaffName);

  // expense_category is GLOBAL (no llc/status column — column is `active`); the
  // fetch already returns active rows ordered by code. Dedupe by code+name and
  // keep numeric code order.
  const dedupedCategories = useMemo(() => {
    const deduped = new Map();
    categories.forEach(c => {
      const key = `${c.code}-${c.name}`.toLowerCase();
      if (!deduped.has(key)) deduped.set(key, c);
    });
    return Array.from(deduped.values()).sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [categories]);

  return (
    <>
      <div className="space-y-3 p-4 border border-border rounded-md bg-muted/20">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs mb-2 block font-semibold">Facility</Label>
            <Select value={alloc.facility_id || ""} onValueChange={v => onChange({ ...alloc, facility_id: v })}>
              <SelectTrigger className="h-9 text-sm">
                <SelectValue placeholder="Select facility">
                  {selectedFacility ? selectedFacility.name : "Select facility"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {sortedFacilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs mb-2 block font-semibold">Category</Label>
            <Select value={alloc.expense_category_id || ""} onValueChange={v => onChange({ ...alloc, expense_category_id: v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select category" /></SelectTrigger>
              <SelectContent>
                {dedupedCategories.map(c => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.code ? `${c.code} - ${c.name}` : c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
            <Select
              value={alloc.staff_id || "none"}
              onValueChange={v => onChange({ ...alloc, staff_id: v === "none" ? null : v, resident_id: v !== "none" ? null : alloc.resident_id })}
            >
              <SelectTrigger className={`h-9 text-sm ${workerMissing ? "border-red-400 ring-1 ring-red-300" : ""}`}><SelectValue placeholder="None" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {sortedStaff.map(s => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.full_name || `${s.first_name} ${s.last_name}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
        const fresh = await base44.entities.VendorRule.list("-created_date", 10000).catch(() => []);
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

function CodingModal({ transaction, categories, facilities, residents, staff, llcId, onClose, onSaved }) {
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
  const defaultFacilityId = autoFacilityId || transaction.facility_id || "";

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

  const totalAllocated = allocations.reduce((s, a) => s + (a.amount || 0), 0);
  const txAmount = Math.abs(transaction.amount || 0);
  const remaining = Math.round((txAmount - totalAllocated) * 100) / 100;
  const balanced = Math.abs(remaining) <= 0.01;
  const giftCardWorkerGap = allocationsHaveGiftCardWorkerGap(categories, allocations);

  const { data: vendorRules = [] } = useQuery({ queryKey: ["vendor-rules"], queryFn: () => base44.entities.VendorRule.list() });

  // Auto-suggest from vendor rules (preserves default facility).
  // Uses the shared matchVendorRuleForTransaction helper — the SAME matcher bulk
  // coding uses — reading the real vendor_rule schema: match_pattern /
  // match_type / category_id / facility_id / active.
  useEffect(() => {
    if (!vendorRules.length) return;
    // A check-register match is more specific (exact amount + payee + date) than a
    // name-pattern rule — never let a late-resolving rule clobber that prefill (#478).
    if (matchedCheck) return;
    // Shared matchVendorRuleForTransaction helper — the SAME matcher bulk coding
    // uses (#480) — reads the real vendor_rule schema: match_pattern / match_type /
    // category_id / facility_id / active.
    const match = matchVendorRuleForTransaction(vendorRules, transaction);
    if (match) {
      setAllocations([{
        facility_id: match.facility_id || defaultFacilityId,
        expense_category_id: match.category_id,
        resident_id: null,
        staff_id: null,
        amount: txAmount,
        notes: "",
      }]);
    }
  }, [vendorRules.length, defaultFacilityId]);

  // ── Check-register auto-match ──────────────────────────────────────────────
  // When the row is a bank CHECK debit, surface the outstanding written check it
  // most likely clears (same LLC + exact amount + check_date 0–45d before the
  // bank date) and pre-fill the coding form from it. NEVER auto-saves — the coder
  // reviews the banner and clicks Save. On save the matched check is marked
  // cleared transactionally (see saveMutation).
  const registerLlcId = llcId || transaction.llc_id || null;
  const isCheckTxn = /check/i.test(transaction.description || "");

  // Vendors — shares VendorCombobox's cache key so we resolve a matched check's
  // vendor display name without a second fetch.
  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors", "coding-combobox"],
    queryFn: async () => {
      const all = await base44.entities.Vendor.list("display_name", 5000);
      return all.filter((v) => v.is_active !== false);
    },
  });
  const vendorById = useMemo(() => Object.fromEntries(vendors.map((v) => [v.id, v])), [vendors]);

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
    setAllocations(allocationsFromCheck(check, defaultFacilityId, txAmount));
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
      return { checkWarning };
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
      toast({ title: "Transaction coded successfully" });
      if (result?.checkWarning) {
        toast({ title: "Check not cleared", description: result.checkWarning, variant: "destructive" });
      }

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
                      <a href={receiptUrl} target="_blank" rel="noopener noreferrer" className="underline truncate">
                        View Receipt
                      </a>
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
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!balanced || giftCardWorkerGap || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {saveMutation.isPending ? "Saving..." : "Save & Mark Coded"}
          </Button>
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
function BulkCodeBar({ selectedTransactions, categories, facilities, vendorRules, llcKeyForRow, onDone }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [categoryId, setCategoryId] = useState("");
  const [payeeVendorId, setPayeeVendorId] = useState(null);
  const [vendorName, setVendorName] = useState("");
  const [useRuleSuggested, setUseRuleSuggested] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total }
  const [result, setResult] = useState(null);

  // expense_category dropdown — same dedupe/order as the single-coding row.
  const dedupedCategories = useMemo(() => {
    const deduped = new Map();
    categories.forEach(c => {
      const key = `${c.code}-${c.name}`.toLowerCase();
      if (!deduped.has(key)) deduped.set(key, c);
    });
    return Array.from(deduped.values()).sort((a, b) => (a.code || 0) - (b.code || 0));
  }, [categories]);

  const count = selectedTransactions.length;
  const canApply = count > 0 && (useRuleSuggested || !!categoryId) && !progress;

  // Code ONE transaction through the shared single-coding path. Returns
  // { coded: true } or { reason } (a skip). Never throws — errors become skips.
  async function codeOne(t) {
    try {
      if (t.reconciled) return { reason: "reconciled — cannot modify" };

      // Facility: resolve from the transaction's own LLC via the single-facility
      // auto-select rule (feed the effective LLC key so the bank-account
      // fallback applies). Multi-facility / unresolvable → manual.
      const resolvedTx = { ...t, llc_id: llcKeyForRow(t) };
      const { autoFacilityId } = facilityOptionsForTransaction(facilities, resolvedTx);
      if (!autoFacilityId) return { reason: "needs manual facility (LLC has multiple facilities)" };

      // Category: fixed, or each transaction's own rule-suggested category.
      let cat = categoryId;
      if (useRuleSuggested) {
        const rule = matchVendorRuleForTransaction(vendorRules, t);
        if (!rule || !rule.category_id) return { reason: "no rule match" };
        cat = rule.category_id;
      }
      if (!cat) return { reason: "no category" };

      // Gift-card/cash 1099 categories need a worker (no worker picker in bulk)
      // — skip rather than mis-file the 1099 amount.
      if (isGiftCard1099CategoryId(categories, cat)) {
        return { reason: "1099 gift-card category — code individually to assign the worker" };
      }

      // Optional vendor applied to the transaction (same fields as single coding).
      if (payeeVendorId || vendorName) {
        await base44.entities.BankTransaction.update(t.id, {
          payee_vendor_id: payeeVendorId || null,
          vendor_name: vendorName || t.vendor_name || null,
        });
      }

      // Idempotent: wipe any prior allocations before writing the single one.
      const prior = await base44.entities.TransactionAllocation.filter({ bank_transaction_id: t.id });
      if (prior.length > 0) {
        await Promise.all(prior.map(a => base44.entities.TransactionAllocation.delete(a.id)));
      }

      // ONE allocation = the transaction's full amount.
      await base44.entities.TransactionAllocation.create({
        bank_transaction_id: t.id,
        facility_id: toUuidOrNull(autoFacilityId),
        expense_category_id: toUuidOrNull(cat),
        resident_id: null,
        staff_id: null,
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
            <Select value={categoryId} onValueChange={setCategoryId} disabled={useRuleSuggested}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select category" /></SelectTrigger>
              <SelectContent>
                {dedupedCategories.map(c => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.code ? `${c.code} - ${c.name}` : c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
            <Switch id="use-rule" checked={useRuleSuggested} onCheckedChange={setUseRuleSuggested} />
            <Label htmlFor="use-rule" className="text-xs cursor-pointer">
              Use each transaction's rule-suggested category
            </Label>
          </div>

          <Button
            className="h-8 text-xs gap-1.5 ml-auto"
            disabled={!canApply || applyMutation.isPending}
            onClick={() => applyMutation.mutate()}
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
      </div>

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

export default function ExpenseCoding() {
  const [llcFilter, setLlcFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [vendorSearch, setVendorSearch] = useState("");
  const [missingReceiptOnly, setMissingReceiptOnly] = useState(false);
  const [coding, setCoding] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  // Debounced copy of the search box — the search is a DB round trip now, so
  // typing "SMUD" must cost one query, not four. Only this value is folded into
  // the query key.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(vendorSearch.trim()), 300);
    return () => clearTimeout(id);
  }, [vendorSearch]);

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: categories = [] } = useQuery({ queryKey: ["expense-categories"], queryFn: () => base44.entities.ExpenseCategory.filter({ active: true }, "code", 1000) });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });
  const { data: cardholders = [] } = useQuery({ queryKey: ["cardholders"], queryFn: () => base44.entities.CardHolder.list() });
  const { data: cardholderContacts = [] } = useQuery({ queryKey: ["cardholder-contacts"], queryFn: () => base44.entities.CardHolderContact.list() });
  const { data: llcs = [], isSuccess: llcsLoaded } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });
  const { data: bankAccounts = [], isSuccess: bankAccountsLoaded } = useQuery({ queryKey: ["bank-accounts", "all"], queryFn: () => base44.entities.BankAccount.list() });
  const { data: vendorRules = [] } = useQuery({ queryKey: ["vendor-rules"], queryFn: () => base44.entities.VendorRule.list() });

  // Server-side form of the LLC filter. It has to reproduce llcKeyForRow(): a
  // row's effective LLC is its own llc_id, or — when that is blank — the llc_id
  // of its BankAccount. So the filter resolves the picked LLC to BOTH key
  // formats (canonical llc_id and entity id, per CLAUDE.md §3 rule 3) and to the
  // set of bank accounts on that LLC, and matches either way.
  const llcScope = useMemo(() => {
    if (llcFilter === "all") return null;
    const match = llcs.find(l => l.llc_id === llcFilter || l.id === llcFilter);
    const keys = Array.from(new Set([llcFilter, match?.llc_id, match?.id].filter(Boolean)));
    const accountIds = bankAccounts.filter(b => b.llc_id && keys.includes(b.llc_id)).map(b => b.id);
    return { keys, accountIds };
  }, [llcFilter, llcs, bankAccounts]);

  // An LLC-scoped query is only correct once the LLC + bank-account lists are in
  // hand; firing early would resolve to a partial key set and hide rows.
  const filtersReady = llcFilter === "all" || (llcsLoaded && bankAccountsLoaded);

  const {
    data: queue,
    isLoading: queueLoading,
    isFetching: queueFetching,
    error: queueError,
  } = useQuery({
    // Every filter is in the key, so React Query refetches on any change and
    // caches per filter combination. The ["bank-transactions"] prefix keeps the
    // existing hierarchical invalidations (coding modal, bulk bar, vendor rules)
    // working untouched.
    queryKey: [
      "bank-transactions",
      "coding-queue",
      {
        llcKeys: llcScope?.keys ?? null,
        llcAccounts: llcScope?.accountIds ?? null,
        facility: facilityFilter,
        missingReceiptOnly,
        search: debouncedSearch,
      },
    ],
    enabled: filtersReady,
    queryFn: async () => {
      // ONE filter builder feeds both the row fetch and the count, so the header
      // number can never describe a different set than the table.
      const build = (select, opts) => {
        let q = supabase
          .from("bank_transaction")
          .select(select, opts)
          .eq("status", "pending_coding")
          // Expense coding handles DEBITS (money out) only. Incoming deposits
          // are matched to AR invoices on the Deposit Matching page.
          .or(NON_DEPOSIT_OR);

        if (llcScope) {
          const parts = [`llc_id.in.(${llcScope.keys.map(pgQuote).join(",")})`];
          if (llcScope.accountIds.length > 0) {
            // The bank-account fallback, for rows imported without an llc_id.
            parts.push(`and(llc_id.is.null,bank_account_id.in.(${llcScope.accountIds.map(pgQuote).join(",")}))`);
          }
          q = q.or(parts.join(","));
        }
        if (facilityFilter !== "all") q = q.eq("facility_id", facilityFilter);
        // "Missing receipt" is receipt_url IS NULL: the coding modal writes
        // `receipt_url: receiptUrl || null`, so this column never holds "".
        if (missingReceiptOnly) q = q.is("receipt_url", null);
        if (debouncedSearch) {
          const pattern = searchPattern(debouncedSearch);
          q = q.or(`description.ilike.${pattern},vendor_name.ilike.${pattern}`);
        }
        return q;
      };

      const [rowsRes, countRes] = await Promise.all([
        build("*")
          .order("transaction_date", { ascending: false })
          // Tie-break so a capped page is deterministic across refetches.
          .order("id", { ascending: false })
          .limit(CODING_QUEUE_BUDGET),
        build("*", { count: "exact", head: true }),
      ]);
      if (rowsRes.error) throw new Error(rowsRes.error.message);
      if (countRes.error) throw new Error(countRes.error.message);

      const rows = rowsRes.data || [];
      // The exact count is the authority on truncation — NOT a "budget + 1"
      // probe row. PostgREST also enforces the project's own max-rows ceiling
      // (1,000 on Supabase by default), so asking for BUDGET + 1 can come back
      // as exactly BUDGET and a probe would report "complete" for a list that
      // isn't. count=exact is unaffected by any row ceiling, so comparing it to
      // what actually arrived detects a short read from EITHER cap.
      const total = countRes.count ?? rows.length;
      return { rows, total, truncated: total > rows.length };
    },
  });

  const transactions = queue?.rows ?? [];
  const totalPending = queue?.total ?? 0;
  // How many actually arrived — the honest denominator for every message below,
  // since the effective ceiling can be the project's max-rows rather than ours.
  const loadedCount = transactions.length;
  // True when more rows match than the budget allows. Everything honest about
  // this page hangs off this flag: the notice, and the select-all gate.
  const truncated = queue?.truncated ?? false;
  const isLoading = queueLoading || !filtersReady;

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
  const llcKeyForRow = (t) => {
    if (!t.llc_id) {
      const acct = bankAccountById[t.bank_account_id];
      return acct?.llc_id || null;
    }
    return t.llc_id;
  };
  // Returns { label, code } for the LLC cell. `label` is what shows in the
  // cell — the LLC.name when available (e.g. "Abounding Peace LLC") because
  // that's the form bookkeepers think in. `code` is the canonical custom
  // llc_id (e.g. "LLC-0001") surfaced via title-tooltip for verification
  // without widening the column.
  const llcDisplay = (key) => {
    if (!key) return { label: "—", code: null };
    const match = llcs.find(l => l.llc_id === key || l.id === key);
    return {
      // Display-only friendly relabel for certain LLCs (legal name unchanged).
      label: llcDisplayName(match || key),
      code: match?.llc_id || (match?.id ? `(no canonical code; entity id ${match.id})` : key),
    };
  };

  // LLC / facility / receipt / search filtering all happens in Postgres now, so
  // `transactions` IS the filtered set. Only non-reconciled rows are selectable
  // (reconciled rows can't be recoded).
  const selectableFiltered = useMemo(() => transactions.filter(t => !t.reconciled), [transactions]);

  // Prune selection to what's still in the filtered/visible set. Keeps the count
  // honest when filters change or coded rows drop off after a bulk run.
  const visibleSelected = useMemo(
    () => selectableFiltered.filter(t => selectedIds.has(t.id)),
    [selectableFiltered, selectedIds]
  );
  const allVisibleSelected = selectableFiltered.length > 0 && visibleSelected.length === selectableFiltered.length;
  const someVisibleSelected = visibleSelected.length > 0 && !allVisibleSelected;

  // Select-all may only mean "all matching". While the result is capped it would
  // silently mean "the newest 1,000 of N" — which is how bulk coding used to
  // under-apply — so it is gated off until a filter or search brings the match
  // count under the budget.
  const selectAllDisabled = selectableFiltered.length === 0 || truncated;

  const toggleRow = (id) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const toggleSelectAll = () => {
    if (selectAllDisabled) return;
    setSelectedIds(prev => {
      const next = new Set(prev);
      // Not truncated → selectableFiltered is the COMPLETE set of matching
      // codable rows, so this selects every match, not just what's on screen.
      if (allVisibleSelected) {
        selectableFiltered.forEach(t => next.delete(t.id));
      } else {
        selectableFiltered.forEach(t => next.add(t.id));
      }
      return next;
    });
  };

  return (
    <div>
      {/* Count comes from a head:true count query using the SAME filters as the
          row fetch — never transactions.length, which is capped by the budget. */}
      <PageHeader
        title="Expense Coding"
        description={
          isLoading
            ? "Loading pending transactions…"
            : `${totalPending.toLocaleString()} transaction${totalPending === 1 ? "" : "s"} pending categorization${
                truncated ? ` · showing the newest ${loadedCount.toLocaleString()}` : ""
              }`
        }
      />

      <div className="flex flex-wrap gap-3 mb-4">
        <Select value={llcFilter} onValueChange={setLlcFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All LLCs" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {/* Emit canonical custom llc_id (CLAUDE.md §3 rule 3); the filter logic above also accepts entity-id format defensively. */}
            {[...llcs].sort((a, b) => (a.name || "").localeCompare(b.name || "")).map(l => (
              <SelectItem key={l.id} value={l.llc_id || l.id}>{l.llc_id || l.id} — {llcDisplayName(l)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-44 h-8 text-xs"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {[...facilities].sort((a,b) => a.name.localeCompare(b.name)).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {/* Searches the whole pending queue in Postgres (ilike on description +
            vendor_name), not just the rows already on screen. */}
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Search all pending vendors or descriptions..." value={vendorSearch} onChange={e => setVendorSearch(e.target.value)} className="pl-8 h-8 text-xs" />
          {queueFetching && !isLoading && (
            <Loader2 className="absolute right-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground animate-spin" />
          )}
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

      {/* The cap, stated out loud. Without this the page shows a partial list
          that looks complete — the original bug. */}
      {truncated && (
        <div className="flex items-start gap-2 p-3 mb-3 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-sm">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-medium">
              Showing the newest {loadedCount.toLocaleString()} of {totalPending.toLocaleString()} matching
              transactions.
            </p>
            <p className="text-xs mt-0.5">
              Select-all is switched off while the list is capped, so a bulk run can never quietly
              apply to "some" of your matches. Pick an LLC, a facility, or type a vendor search —
              select-all turns back on as soon as every match fits on the list.
            </p>
          </div>
        </div>
      )}

      {visibleSelected.length > 0 && (
        <BulkCodeBar
          selectedTransactions={visibleSelected}
          categories={categories}
          facilities={facilities}
          vendorRules={vendorRules}
          llcKeyForRow={llcKeyForRow}
          onDone={(codedIds) => setSelectedIds(prev => {
            const next = new Set(prev);
            codedIds.forEach(id => next.delete(id));
            return next;
          })}
        />
      )}

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : queueError ? (
            // Surfaced rather than swallowed — a failed query must never look
            // like an empty queue.
            <EmptyState
              icon={AlertTriangle}
              title="Could not load the coding queue"
              description={queueError.message}
            />
          ) : transactions.length === 0 ? (
            <EmptyState
              icon={Code2}
              title="Queue empty"
              description={
                llcFilter !== "all" || facilityFilter !== "all" || missingReceiptOnly || debouncedSearch
                  ? "No pending transactions match these filters."
                  : "No transactions pending coding."
              }
            />
          ) : (
            <Table>
              <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allVisibleSelected ? true : (someVisibleSelected ? "indeterminate" : false)}
                    onCheckedChange={toggleSelectAll}
                    aria-label={
                      truncated
                        ? `Select all is unavailable — ${totalPending.toLocaleString()} transactions match but only the newest ${loadedCount.toLocaleString()} are loaded. Narrow the filters to select them all.`
                        : `Select all ${selectableFiltered.length} matching transactions`
                    }
                    title={
                      truncated
                        ? "Narrow the filters until every match is loaded to select them all"
                        : undefined
                    }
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
              {transactions.map(t => {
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
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setCoding(t)}>
                          Code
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

      {coding && (
        <CodingModal
          transaction={coding}
          categories={categories}
          facilities={facilities}
          residents={residents}
          staff={staff}
          llcId={llcKeyForRow(coding)}
          onClose={() => setCoding(null)}
          onSaved={() => setCoding(null)}
        />
      )}
    </div>
  );
}